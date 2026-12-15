import {
  berlinDay,
  stepSchedule,
  type EditionTarget,
  type MigrationAddress,
  type MigrationItem,
  type MigrationReport,
  type OfferTarget,
} from "@bnz-abo/core";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import {
  billingCycles,
  contractEvents,
  contracts,
  migrationBatches,
  migrationContracts,
  migrationEditions,
  migrationOffers,
  plans,
} from "../schema/index.js";
import { open, seal, type Keyring } from "../secret-box.js";
import { createContract } from "./contracts.js";
import { planTerms } from "./plans.js";
import { enqueueMail } from "./renewals.js";

/*
 * Umzug der Bestandsabos (A9): Zuordnungen, Import in die App (ohne Abbuchung, Stichtag leer),
 * Stand in Shopify und bei den Anbietern, Aktivierung und Rückgängig je Importlauf.
 * Vorbild: wawisys packages/db/src/queries/subscription-import.ts (Stand 03.12.2026); neu geschrieben.
 */

/* ---- Zuordnung ---- */

export async function migrationMappings(tx: Tx): Promise<{
  editions: Map<string, EditionTarget>;
  offers: Map<string, OfferTarget>;
}> {
  const editionRows = await tx.select().from(migrationEditions);
  const offerRows = await tx
    .select({ offerId: migrationOffers.offerId, plan: plans })
    .from(migrationOffers)
    .innerJoin(plans, eq(plans.id, migrationOffers.planId));
  return {
    editions: new Map(
      editionRows.map((e) => [
        e.legacyKey,
        { variantGid: e.variantGid, title: e.title, sku: e.sku },
      ]),
    ),
    offers: new Map(
      offerRows.map((o) => [
        o.offerId,
        { planId: o.plan.id, terms: planTerms(o.plan), isGift: o.plan.isGift },
      ]),
    ),
  };
}

export async function mappingCounts(tx: Tx): Promise<{ editions: number; offers: number }> {
  const [e] = await tx.select({ n: sql<number>`count(*)::int` }).from(migrationEditions);
  const [o] = await tx.select({ n: sql<number>`count(*)::int` }).from(migrationOffers);
  return { editions: e?.n ?? 0, offers: o?.n ?? 0 };
}

/** Box-Zuordnung ersetzen */
export async function saveEditionMapping(
  tx: Tx,
  shopId: string,
  entries: { key: string; target: EditionTarget }[],
): Promise<number> {
  await tx.delete(migrationEditions);
  const unique = new Map(entries.map((e) => [e.key, e.target]));
  if (unique.size > 0)
    await tx.insert(migrationEditions).values(
      [...unique].map(([legacyKey, t]) => ({
        shopId,
        legacyKey,
        variantGid: t.variantGid,
        title: t.title.slice(0, 200),
        sku: t.sku.slice(0, 100),
      })),
    );
  return unique.size;
}

/** Angebots-Zuordnung ersetzen; Selling-Plan-GIDs werden über die Pläne der App aufgelöst */
export async function saveOfferMapping(
  tx: Tx,
  shopId: string,
  entries: { offerId: string; planId: string | null; sellingPlanGid: string | null }[],
): Promise<{ saved: number; unknown: string[] }> {
  const known = await tx.select({ id: plans.id, gid: plans.shopifyPlanGid }).from(plans);
  const byId = new Set(known.map((p) => p.id));
  const byGid = new Map(known.filter((p) => p.gid).map((p) => [p.gid!, p.id]));
  const unknown: string[] = [];
  const resolved = new Map<string, string>();
  for (const e of entries) {
    const planId =
      e.planId && byId.has(e.planId)
        ? e.planId
        : e.sellingPlanGid
          ? (byGid.get(e.sellingPlanGid) ?? null)
          : null;
    if (planId) resolved.set(e.offerId, planId);
    else unknown.push(e.offerId);
  }
  await tx.delete(migrationOffers);
  if (resolved.size > 0)
    await tx
      .insert(migrationOffers)
      .values([...resolved].map(([offerId, planId]) => ({ shopId, offerId, planId })));
  return { saved: resolved.size, unknown };
}

/* ---- Import ---- */

/** Was nur bis zum Anlegen in Shopify gebraucht wird (verschlüsselt) */
export interface MigrationPayload {
  firstName: string;
  lastName: string;
  phone: string;
  shipping: MigrationAddress;
  billing: MigrationAddress | null;
  paypalAgreementId: string | null;
  /** Termin für den Shopify-Vertrag (nächster Versand bzw. Abbuchung) */
  nextShipmentAt: string;
}

const payloadContext = (contractId: string) => `migration_contracts:${contractId}`;

export function readMigrationPayload(
  row: { contractId: string; payloadEncrypted: string | null },
  keyring: Keyring,
): MigrationPayload | null {
  if (!row.payloadEncrypted) return null;
  return JSON.parse(
    open(row.payloadEncrypted, keyring, payloadContext(row.contractId)),
  ) as MigrationPayload;
}

export interface ImportResult {
  /** null = nichts Neues in der Datei */
  batchId: string | null;
  created: number;
  /** Schon bei einem früheren Import übernommen (gleiche Abo-ID) */
  existing: number;
}

/**
 * Geprüfte Abos anlegen: Status wie in der Altplattform, Stichtag leer (Regel 2: die App bucht erst
 * nach der Aktivierung der Kohorte ab). Schon umgezogene Abos (gleiche Herkunft) bleiben unverändert.
 */
export async function importMigration(
  tx: Tx,
  shopId: string,
  input: {
    cohort: string;
    fileName: string;
    paypalRoute: "shopify" | "paypal_direct";
    items: MigrationItem[];
    report: MigrationReport;
    staffId: string | null;
  },
  keyring: Keyring,
): Promise<ImportResult> {
  const refs = input.items.map((i) => i.ref);
  const existing = new Set<string>();
  for (let i = 0; i < refs.length; i += 1000) {
    const rows = await tx
      .select({ ref: contracts.importRef })
      .from(contracts)
      .where(inArray(contracts.importRef, refs.slice(i, i + 1000)));
    for (const r of rows) if (r.ref) existing.add(r.ref);
  }
  // Nichts Neues: kein leerer Lauf
  if (input.items.every((i) => existing.has(i.ref)))
    return { batchId: null, created: 0, existing: existing.size };
  const [batch] = await tx
    .insert(migrationBatches)
    .values({
      shopId,
      cohort: input.cohort,
      fileName: input.fileName,
      paypalRoute: input.paypalRoute,
      report: input.report,
      staffId: input.staffId,
    })
    .returning({ id: migrationBatches.id });
  const batchId = batch!.id;

  let created = 0;
  for (const item of input.items) {
    if (existing.has(item.ref)) continue;
    const { id } = await createContract(
      tx,
      shopId,
      {
        email: item.email,
        planId: item.planId,
        terms: item.terms,
        billingProvider: item.provider,
        paymentRef: item.paymentRef,
        billingFrom: null,
        status: item.status,
        startedAt: item.startedAt,
        nextBillingAt: item.nextBillingAt,
        deliveries: item.deliveries,
        prepaidThrough: item.prepaidThrough,
        pauseYear: item.pauseYear,
        pausesInYear: item.pausesInYear,
        endsAfterDelivery: item.endsAfterDelivery,
        cancelledAt: item.cancelledAt,
        giftInfo: item.giftInfo,
        importRef: item.ref,
        lines: [item.line],
        actor: "import",
        details: {
          cohort: input.cohort,
          legacyId: item.legacyId,
          ...(item.remainingPrepaid ? { remainingPrepaid: item.remainingPrepaid } : {}),
          ...(item.warnings.length ? { warnings: item.warnings } : {}),
        },
      },
      keyring,
    );
    if (item.cancelReason)
      await tx
        .update(contracts)
        .set({ cancelReason: item.cancelReason })
        .where(eq(contracts.id, id));
    const payload: MigrationPayload = {
      firstName: item.firstName,
      lastName: item.lastName,
      phone: item.phone,
      shipping: item.shipping,
      billing: item.billing,
      paypalAgreementId: item.paypalAgreementId,
      nextShipmentAt: item.nextShipmentAt.toISOString(),
    };
    await tx.insert(migrationContracts).values({
      contractId: id,
      shopId,
      batchId,
      legacyId: item.legacyId,
      payloadEncrypted: seal(JSON.stringify(payload), keyring, payloadContext(id)),
      refCheck: item.provider === "shopify" ? "not_needed" : "unchecked",
    });
    created++;
  }
  return { batchId, created, existing: existing.size };
}

/* ---- Shopify ---- */

export type MigrationRow = typeof migrationContracts.$inferSelect;

/** Abos, die noch in Shopify angelegt werden müssen (gesperrt für den Job) */
export async function pendingShopify(tx: Tx, batchId: string, limit = 25) {
  return tx
    .select({ migration: migrationContracts, contract: contracts })
    .from(migrationContracts)
    .innerJoin(contracts, eq(contracts.id, migrationContracts.contractId))
    .where(
      and(eq(migrationContracts.batchId, batchId), eq(migrationContracts.shopifyState, "pending")),
    )
    .orderBy(asc(contracts.number))
    .limit(limit)
    .for("update", { of: migrationContracts, skipLocked: true });
}

export async function markShopifyCreated(
  tx: Tx,
  shopId: string,
  contractId: string,
  input: { contractGid: string; customerGid: string; paymentMethodGid: string | null },
): Promise<void> {
  await tx
    .update(contracts)
    .set({ shopifyContractGid: input.contractGid, shopifyCustomerGid: input.customerGid })
    .where(eq(contracts.id, contractId));
  await tx
    .update(migrationContracts)
    .set({
      shopifyState: "created",
      shopifyError: null,
      paymentMethodGid: input.paymentMethodGid,
      // Adresse und Namen stehen jetzt in Shopify – die Kopie hier wird nicht mehr gebraucht
      payloadEncrypted: null,
    })
    .where(eq(migrationContracts.contractId, contractId));
  await tx.insert(contractEvents).values({
    shopId,
    contractId,
    type: "imported",
    actor: "import",
    details: { shopify: input.contractGid },
  });
}

/** Zwischenstand: Zahlungsart angelegt, Vertrag noch nicht (eine Wiederholung nutzt sie) */
export async function notePaymentMethod(tx: Tx, contractId: string, gid: string): Promise<void> {
  await tx
    .update(migrationContracts)
    .set({ paymentMethodGid: gid })
    .where(eq(migrationContracts.contractId, contractId));
}

export async function markShopifyFailed(tx: Tx, contractId: string, error: string): Promise<void> {
  await tx
    .update(migrationContracts)
    .set({ shopifyState: "failed", shopifyError: error.slice(0, 500) })
    .where(eq(migrationContracts.contractId, contractId));
}

/** Fehlgeschlagene erneut versuchen */
export async function retryShopify(tx: Tx, batchId: string): Promise<number> {
  const rows = await tx
    .update(migrationContracts)
    .set({ shopifyState: "pending", shopifyError: null })
    .where(
      and(eq(migrationContracts.batchId, batchId), eq(migrationContracts.shopifyState, "failed")),
    )
    .returning({ id: migrationContracts.contractId });
  return rows.length;
}

/* ---- Referenzen beim Anbieter ---- */

/** Weg-B-Abos, deren Referenz noch nicht (erfolgreich) geprüft ist */
export async function refsToCheck(tx: Tx, batchId: string, limit = 50) {
  return tx
    .select({ migration: migrationContracts, contract: contracts })
    .from(migrationContracts)
    .innerJoin(contracts, eq(contracts.id, migrationContracts.contractId))
    .where(
      and(
        eq(migrationContracts.batchId, batchId),
        inArray(migrationContracts.refCheck, ["unchecked"]),
      ),
    )
    .orderBy(asc(contracts.number))
    .limit(limit)
    .for("update", { of: migrationContracts, skipLocked: true });
}

export async function markRefCheck(
  tx: Tx,
  contractId: string,
  ok: boolean,
  error: string | null = null,
): Promise<void> {
  await tx
    .update(migrationContracts)
    .set({ refCheck: ok ? "ok" : "failed", refError: ok ? null : (error ?? "").slice(0, 500) })
    .where(eq(migrationContracts.contractId, contractId));
}

/** Fehlgeschlagene Referenzen erneut prüfen lassen (z. B. nach Korrektur beim Anbieter) */
export async function resetRefChecks(tx: Tx, batchId: string): Promise<number> {
  const rows = await tx
    .update(migrationContracts)
    .set({ refCheck: "unchecked", refError: null })
    .where(and(eq(migrationContracts.batchId, batchId), eq(migrationContracts.refCheck, "failed")))
    .returning({ id: migrationContracts.contractId });
  return rows.length;
}

/* ---- Übersicht und Abgleich ---- */

export interface BatchOverview {
  id: string;
  cohort: string;
  fileName: string;
  paypalRoute: string;
  status: string;
  createdAt: Date;
  report: MigrationReport;
  contracts: number;
  shopify: Record<string, number>;
  refs: Record<string, number>;
  activated: number;
  byProvider: Record<string, number>;
  byStatus: Record<string, number>;
  /** Summe der nächsten Abbuchung (Cent) in der App – Abgleich mit dem Bericht der Datei */
  amount: number;
}

export async function listBatches(tx: Tx): Promise<BatchOverview[]> {
  const batches = await tx
    .select()
    .from(migrationBatches)
    .orderBy(desc(migrationBatches.createdAt));
  if (batches.length === 0) return [];
  const rows = await tx
    .select({
      batchId: migrationContracts.batchId,
      shopifyState: migrationContracts.shopifyState,
      refCheck: migrationContracts.refCheck,
      provider: contracts.billingProvider,
      status: contracts.status,
      billingFrom: contracts.billingFrom,
      nextBillingAt: contracts.nextBillingAt,
      amount: sql<number>`coalesce((select sum(l.base_price * l.quantity) from contract_lines l where l.contract_id = ${contracts.id}), 0)::int`,
    })
    .from(migrationContracts)
    .innerJoin(contracts, eq(contracts.id, migrationContracts.contractId));
  const inc = (r: Record<string, number>, k: string) => (r[k] = (r[k] ?? 0) + 1);
  return batches.map((b) => {
    const mine = rows.filter((r) => r.batchId === b.id);
    const o: BatchOverview = {
      id: b.id,
      cohort: b.cohort,
      fileName: b.fileName,
      paypalRoute: b.paypalRoute,
      status: b.status,
      createdAt: b.createdAt,
      report: b.report,
      contracts: mine.length,
      shopify: {},
      refs: {},
      activated: 0,
      byProvider: {},
      byStatus: {},
      amount: 0,
    };
    for (const r of mine) {
      inc(o.shopify, r.shopifyState);
      inc(o.refs, r.refCheck);
      inc(o.byProvider, r.provider);
      inc(o.byStatus, r.status);
      if (r.billingFrom) o.activated++;
      if (r.nextBillingAt) o.amount += r.amount;
    }
    return o;
  });
}

/** Abos eines Laufs mit Problemen (Shopify oder Referenz) für die Liste im Admin */
export async function batchProblems(tx: Tx, batchId: string, limit = 200) {
  return tx
    .select({
      contractId: contracts.id,
      number: contracts.number,
      email: contracts.email,
      legacyId: migrationContracts.legacyId,
      provider: contracts.billingProvider,
      shopifyState: migrationContracts.shopifyState,
      shopifyError: migrationContracts.shopifyError,
      refCheck: migrationContracts.refCheck,
      refError: migrationContracts.refError,
    })
    .from(migrationContracts)
    .innerJoin(contracts, eq(contracts.id, migrationContracts.contractId))
    .where(
      and(
        eq(migrationContracts.batchId, batchId),
        sql`(${migrationContracts.shopifyState} = 'failed' or ${migrationContracts.refCheck} = 'failed')`,
      ),
    )
    .orderBy(asc(contracts.number))
    .limit(limit);
}

/* ---- Aktivierung ---- */

export class MigrationError extends Error {}

export interface ActivationResult {
  activated: number;
  /** Abos mit vorgerücktem Termin – der Termin in Shopify wird nachgezogen */
  advancedIds: string[];
  /** Termine vor dem Stichtag, die die Altplattform noch abrechnet: vorgerückt */
  advanced: number;
  mails: number;
}

/**
 * Stichtag für alle Abos eines Laufs setzen (CLAUDE.md Regel 2: ab hier bucht nur die App ab).
 * Voraussetzung: alle in Shopify angelegt, alle Weg-B-Referenzen geprüft. Termine vor dem Stichtag
 * rechnet noch die Altplattform ab: sie werden in den Takt nach dem Stichtag vorgerückt und als
 * Lieferungen gezählt. Jeder Kunde bekommt die Mail „Abo umgezogen“ (einmal je Abo).
 */
export async function activateBatch(
  tx: Tx,
  shopId: string,
  input: { batchId: string; from: string; staffId: string | null; today: string },
): Promise<ActivationResult> {
  const [batch] = await tx
    .select()
    .from(migrationBatches)
    .where(eq(migrationBatches.id, input.batchId))
    .for("update");
  if (!batch || batch.status !== "imported") throw new MigrationError("Lauf nicht gefunden.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.from) || input.from <= input.today)
    throw new MigrationError("Der Stichtag muss in der Zukunft liegen.");

  const rows = await tx
    .select({ migration: migrationContracts, contract: contracts })
    .from(migrationContracts)
    .innerJoin(contracts, eq(contracts.id, migrationContracts.contractId))
    .where(eq(migrationContracts.batchId, input.batchId))
    .for("update", { of: contracts });
  const open = rows.filter((r) => !r.contract.billingFrom);
  const notInShopify = open.filter((r) => r.migration.shopifyState !== "created").length;
  if (notInShopify > 0)
    throw new MigrationError(`${notInShopify} Abo(s) sind noch nicht in Shopify angelegt.`);
  const refs = open.filter((r) => !["ok", "not_needed"].includes(r.migration.refCheck)).length;
  if (refs > 0)
    throw new MigrationError(`${refs} Zahlungsreferenz(en) sind nicht geprüft oder ungültig.`);

  const result: ActivationResult = { activated: 0, advancedIds: [], advanced: 0, mails: 0 };
  for (const { contract: c } of open) {
    let next = c.nextBillingAt;
    let deliveries = c.deliveries;
    let steps = 0;
    while (next && berlinDay(next) < input.from && steps < 24) {
      next = stepSchedule(c.terms, next);
      deliveries++;
      steps++;
    }
    await tx
      .update(contracts)
      .set({ billingFrom: input.from, nextBillingAt: next, deliveries, updatedAt: new Date() })
      .where(eq(contracts.id, c.id));
    await tx
      .update(migrationContracts)
      .set({ billingFrom: input.from })
      .where(eq(migrationContracts.contractId, c.id));
    await tx.insert(contractEvents).values({
      shopId,
      contractId: c.id,
      type: "activated",
      actor: "merchant",
      details: {
        billingFrom: input.from,
        cohort: batch.cohort,
        staffId: input.staffId,
        ...(steps ? { legacyDeliveries: steps, nextBillingAt: next?.toISOString() ?? null } : {}),
      },
    });
    if (steps) {
      result.advanced++;
      if (c.shopifyContractGid && next) result.advancedIds.push(c.id);
    }
    result.activated++;
    if (
      await enqueueMail(tx, shopId, {
        contractId: c.id,
        template: "subscription_migrated",
        key: "migrated",
        recipient: c.email,
        data: { number: c.number, billingFrom: input.from },
      })
    )
      result.mails++;
  }
  return result;
}

/* ---- Rückgängig ---- */

/**
 * Lauf zurücknehmen: nur, solange kein Abo aktiviert ist und keine Abbuchung der App besteht. Der
 * Job storniert danach die Verträge in Shopify und löscht die Abos (Zahlungsarten und Mandate
 * bleiben unberührt, CLAUDE.md Regel 3).
 */
export async function startUndo(tx: Tx, batchId: string): Promise<number> {
  const [batch] = await tx
    .select()
    .from(migrationBatches)
    .where(eq(migrationBatches.id, batchId))
    .for("update");
  if (!batch || batch.status !== "imported") throw new MigrationError("Lauf nicht gefunden.");
  const [active] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(migrationContracts)
    .innerJoin(contracts, eq(contracts.id, migrationContracts.contractId))
    .where(and(eq(migrationContracts.batchId, batchId), sql`${contracts.billingFrom} is not null`));
  if ((active?.n ?? 0) > 0)
    throw new MigrationError(
      "Abos dieses Laufs sind schon aktiviert – Rückgängig geht nicht mehr.",
    );
  const [cycles] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(billingCycles)
    .innerJoin(migrationContracts, eq(migrationContracts.contractId, billingCycles.contractId))
    .where(eq(migrationContracts.batchId, batchId));
  if ((cycles?.n ?? 0) > 0)
    throw new MigrationError("Zu Abos dieses Laufs gibt es Abbuchungen – Rückgängig geht nicht.");
  await tx
    .update(migrationBatches)
    .set({ status: "undoing" })
    .where(eq(migrationBatches.id, batchId));
  const [n] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(migrationContracts)
    .where(eq(migrationContracts.batchId, batchId));
  return n?.n ?? 0;
}

/** Nächste Abos zum Zurücknehmen (mit Vertrags-GID für die Stornierung in Shopify) */
export async function undoCandidates(tx: Tx, batchId: string, limit = 25) {
  return tx
    .select({
      contractId: contracts.id,
      shopifyContractGid: contracts.shopifyContractGid,
      billingFrom: contracts.billingFrom,
    })
    .from(migrationContracts)
    .innerJoin(contracts, eq(contracts.id, migrationContracts.contractId))
    .where(eq(migrationContracts.batchId, batchId))
    .limit(limit)
    .for("update", { of: contracts, skipLocked: true });
}

/** Abo eines zurückgenommenen Laufs löschen (Positionen, Verlauf, Mails hängen per CASCADE dran) */
export async function deleteMigratedContract(tx: Tx, contractId: string): Promise<void> {
  await tx
    .delete(contracts)
    .where(and(eq(contracts.id, contractId), isNull(contracts.billingFrom)));
}

export async function finishUndo(tx: Tx, batchId: string, now = new Date()): Promise<boolean> {
  const [left] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(migrationContracts)
    .where(eq(migrationContracts.batchId, batchId));
  if ((left?.n ?? 0) > 0) return false;
  await tx
    .update(migrationBatches)
    .set({ status: "undone", undoneAt: now })
    .where(eq(migrationBatches.id, batchId));
  return true;
}
