/*
 * Quelle: wawisys packages/db/src/queries/subscription-portal.ts und subscription-contracts.ts
 * (createSubscriptionCancellation), Stand 03.12.2026.
 * Abo-App: Anmeldung auch über das Shopify-Kundenkonto (App Proxy, logged_in_customer_id); die
 * Sitzung läuft ohne Cookie (Kennung in Links/Formularen). Pause = nächste Box um einen Takt
 * verschieben mit Jahreszähler. Änderungen, die Shopify betreffen (Termin, Adresse, Rabatt,
 * Kündigung), zieht die App danach im Shopify-Vertrag nach – diese Funktionen ändern nur die
 * Datenbank und geben zurück, was zu tun ist. Ohne Einmal-Artikel, Boxen, Intervall, Menge, Tausch.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  OTHER_REASON,
  berlinDay,
  cancelCheck,
  cycleAmount,
  formatDeliveryDate,
  isFinished,
  nextBillingAfter,
  nextDelivery,
  offerDiscount,
  offerPauseUntil,
  pauseCheck,
  presentOffer,
  type CancelReason,
  type CustomerAction,
  type OfferView,
} from "@bnz-abo/core";
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import {
  billingCycles,
  cancellations,
  contractEvents,
  contractLines,
  contracts,
  mails,
  portalSessions,
  portalTokens,
} from "../schema/index.js";
import type { Contract } from "./contracts.js";
import { getShopSettings } from "./editions.js";
import { endContract, enqueueMail } from "./renewals.js";

export const PORTAL_LINK_MINUTES = 30;
export const PORTAL_SESSION_HOURS = 2;
/** Höchstens so viele Anmeldelinks je Adresse und Stunde */
export const PORTAL_LINKS_PER_HOUR = 3;
/** Höchstens ein angenommenes Rückhalteangebot je Abo in diesem Zeitraum */
export const OFFER_EVERY_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;

export class PortalError extends Error {}

/** Wer ist angemeldet: Kunde mit Shopify-Konto (App Proxy) oder per Anmeldelink (E-Mail) */
export type PortalIdentity =
  { kind: "customer"; customerGid: string } | { kind: "email"; email: string };

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
export const normalizeEmail = (email: string) => email.trim().toLowerCase();
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

const owns = (who: PortalIdentity) =>
  who.kind === "customer"
    ? eq(contracts.shopifyCustomerGid, who.customerGid)
    : sql`lower(${contracts.email}) = ${normalizeEmail(who.email)}`;

async function addEvent(
  tx: Tx,
  shopId: string,
  contractId: string,
  type: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await tx.insert(contractEvents).values({ shopId, contractId, type, actor: "customer", details });
}

/* ---- Anmeldung ---- */

/**
 * Anmeldelink anfordern. Gibt es zur Adresse kein Abo, passiert nichts – die Seite antwortet
 * trotzdem gleich (niemand soll erfahren, wer ein Abo hat). Der Link liegt im Mail-Ausgang; der
 * Versand muss ihn danach aus `data` löschen (nur 30 Minuten gültig, einmal benutzbar).
 */
export async function requestPortalLink(
  tx: Tx,
  shopId: string,
  email: string,
  now = new Date(),
): Promise<boolean> {
  const address = normalizeEmail(email);
  const [contract] = await tx
    .select({ id: contracts.id })
    .from(contracts)
    .where(sql`lower(${contracts.email}) = ${address}`)
    .limit(1);
  if (!contract) return false;
  const [{ recent } = { recent: 0 }] = await tx
    .select({ recent: sql<number>`count(*)::int` })
    .from(portalTokens)
    .where(
      and(
        eq(portalTokens.email, address),
        gt(portalTokens.createdAt, new Date(now.getTime() - 60 * 60_000)),
      ),
    );
  if (recent >= PORTAL_LINKS_PER_HOUR) return false;
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + PORTAL_LINK_MINUTES * 60_000);
  await tx.insert(portalTokens).values({
    shopId,
    email: address,
    tokenHash: hash(token),
    expiresAt,
    createdAt: now,
  });
  await enqueueMail(tx, shopId, {
    contractId: null,
    template: "subscription_portal_link",
    key: `portal_link:${hash(token).slice(0, 24)}`,
    recipient: address,
    data: { token, expiresAt: expiresAt.toISOString() },
  });
  return true;
}

/** Link einlösen: einmal, innerhalb von 30 Minuten. Gibt die Kennung der neuen Sitzung zurück. */
export async function consumePortalLink(
  tx: Tx,
  shopId: string,
  token: string,
  now = new Date(),
): Promise<string | null> {
  if (!TOKEN.test(token)) return null;
  const [link] = await tx
    .update(portalTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(portalTokens.tokenHash, hash(token)),
        isNull(portalTokens.usedAt),
        gt(portalTokens.expiresAt, now),
      ),
    )
    .returning();
  if (!link) return null;
  const session = randomBytes(32).toString("base64url");
  await tx.insert(portalSessions).values({
    shopId,
    email: link.email,
    tokenHash: hash(session),
    expiresAt: new Date(now.getTime() + PORTAL_SESSION_HOURS * 60 * 60_000),
  });
  return session;
}

/** Adresse zur Sitzung oder null, wenn abgelaufen oder unbekannt */
export async function portalSessionEmail(
  tx: Tx,
  session: string | null | undefined,
  now = new Date(),
): Promise<string | null> {
  if (!session || !TOKEN.test(session)) return null;
  const [row] = await tx
    .select({ email: portalSessions.email })
    .from(portalSessions)
    .where(and(eq(portalSessions.tokenHash, hash(session)), gt(portalSessions.expiresAt, now)));
  return row?.email ?? null;
}

export async function endPortalSession(tx: Tx, session: string): Promise<void> {
  await tx.delete(portalSessions).where(eq(portalSessions.tokenHash, hash(session)));
}

/* ---- Übersicht ---- */

export interface PortalContract {
  contract: Contract;
  lines: (typeof contractLines.$inferSelect)[];
  /** Die nächste Lieferung wird gerade abgebucht – Änderungen am Termin gehen erst danach */
  charging: boolean;
  /** Ein Rückhalteangebot wurde in den letzten 365 Tagen angenommen */
  recentOffer: boolean;
}

/** Abos des Kunden, laufende zuerst. Mit `number` nur dieses (gesperrt bis Transaktionsende). */
export async function listPortalContracts(
  tx: Tx,
  who: PortalIdentity,
  now = new Date(),
  number: number | null = null,
): Promise<PortalContract[]> {
  const query = tx
    .select()
    .from(contracts)
    .where(and(owns(who), number === null ? undefined : eq(contracts.number, number)))
    .orderBy(
      sql`case ${contracts.status} when 'active' then 0 when 'paused' then 1 when 'cancelled' then 2 else 3 end`,
      desc(contracts.startedAt),
    );
  const rows = number === null ? await query : await query.for("update");
  if (rows.length === 0) return [];
  const ids = rows.map((c) => c.id);
  const [lines, open, offers] = await Promise.all([
    tx
      .select()
      .from(contractLines)
      .where(inArray(contractLines.contractId, ids))
      .orderBy(asc(contractLines.position)),
    tx
      .select({ contractId: billingCycles.contractId })
      .from(billingCycles)
      .where(and(inArray(billingCycles.contractId, ids), eq(billingCycles.status, "charging"))),
    tx
      .select({ contractId: contractEvents.contractId })
      .from(contractEvents)
      .where(
        and(
          inArray(contractEvents.contractId, ids),
          eq(contractEvents.type, "retention_accepted"),
          gt(contractEvents.createdAt, new Date(now.getTime() - OFFER_EVERY_DAYS * DAY_MS)),
        ),
      ),
  ]);
  const charging = new Set(open.map((o) => o.contractId));
  const offered = new Set(offers.map((o) => o.contractId));
  return rows.map((contract) => ({
    contract,
    lines: lines.filter((l) => l.contractId === contract.id),
    charging: charging.has(contract.id),
    recentOffer: offered.has(contract.id),
  }));
}

async function forChange(tx: Tx, who: PortalIdentity, number: number, now: Date) {
  const [found] = await listPortalContracts(tx, who, now, number);
  if (!found)
    throw new PortalError("Dieses Abo gibt es nicht oder es gehört zu einem anderen Konto.");
  return found;
}

/** Erlaubte Kundenaktionen und Grenzen des Shops */
export async function portalSettings(tx: Tx, shopId: string) {
  const s = await getShopSettings(tx, shopId);
  return {
    customerActions: s.customerActions as CustomerAction[],
    pauseLimitPerYear: s.pauseLimitPerYear,
    pauseNote: s.pauseNote,
    cancelReasons: s.cancelReasons as CancelReason[],
    alertEmail: s.alertEmail,
  };
}

/** Noch nicht abgebuchten Zyklus streichen – der Planer legt ihn zum neuen Termin wieder an */
async function dropScheduledCycle(tx: Tx, contractId: string, reason: string, now: Date) {
  await tx
    .update(billingCycles)
    .set({ status: "skipped", lastError: reason, retryAt: null, updatedAt: now })
    .where(and(eq(billingCycles.contractId, contractId), eq(billingCycles.status, "scheduled")));
}

/** Ergebnis einer Änderung: was die App danach in Shopify nachziehen muss */
export interface PortalChange {
  contractId: string;
  shopifyContractGid: string | null;
  message: string;
  /** Neuer Termin der nächsten Abbuchung (Pause, Angebot) */
  nextBillingAt?: Date;
  /** Rückhalterabatt am Shopify-Vertrag (Prozent, so viele Abbuchungen) */
  discount?: { percent: number; cycles: number };
}

async function moveNextBilling(
  tx: Tx,
  contract: Contract,
  until: Date,
  now: Date,
  counter: { pauseYear: number; pausesInYear: number } | null,
) {
  await dropScheduledCycle(tx, contract.id, "Verschoben im Kundenportal", now);
  await tx
    .update(contracts)
    .set({ nextBillingAt: until, ...(counter ?? {}), updatedAt: now })
    .where(eq(contracts.id, contract.id));
}

/* ---- Pausieren ---- */

/** Nächste Box um einen Takt verschieben (zählt als Pause im Kalenderjahr) */
export async function pauseFromPortal(
  tx: Tx,
  shopId: string,
  who: PortalIdentity,
  number: number,
  now = new Date(),
): Promise<PortalChange> {
  const { contract, charging } = await forChange(tx, who, number, now);
  if (charging)
    throw new PortalError(
      "Die nächste Lieferung wird gerade abgebucht. Pausieren geht danach wieder.",
    );
  const settings = await portalSettings(tx, shopId);
  const check = pauseCheck(contract, settings, now);
  if (!check.ok) throw new PortalError(check.reason);
  const year = Number(berlinDay(now).slice(0, 4));
  const used = contract.pauseYear === year ? contract.pausesInYear : 0;
  await moveNextBilling(tx, contract, check.until, now, {
    pauseYear: year,
    pausesInYear: used + 1,
  });
  await addEvent(tx, shopId, contract.id, "paused", {
    via: "Kundenportal",
    from: contract.nextBillingAt?.toISOString(),
    until: check.until.toISOString(),
    pausesInYear: used + 1,
  });
  await enqueueMail(tx, shopId, {
    contractId: contract.id,
    template: "subscription_paused",
    key: `paused:${berlinDay(check.until)}`,
    recipient: contract.email,
    data: { until: check.until.toISOString(), left: check.left },
  });
  return {
    contractId: contract.id,
    shopifyContractGid: contract.shopifyContractGid,
    nextBillingAt: check.until,
    message: `Dein Abo ist pausiert. Die nächste Box kommt zum ${formatDeliveryDate(check.until)}.`,
  };
}

/* ---- Kündigen (§ 312k BGB) ---- */

export interface CancellationInput {
  name: string;
  email: string;
  /** Wie eingegeben: Abo-Nummer oder andere Angabe zum Vertrag */
  contract: string;
  kind: "ordinary" | "extraordinary";
  reason: string;
  /** JJJJ-MM-TT oder null = zum nächstmöglichen Termin */
  effectiveDate: string | null;
}

export interface CancellationResult {
  cancellationId: string;
  receivedAt: Date;
  applied: boolean;
  contractId: string | null;
  shopifyContractGid: string | null;
  /** Bei wirksamer Kündigung: nach welcher Lieferung das Abo endet */
  endsAfterDelivery: number | null;
  /** Keine Lieferung mehr offen – Abo sofort beendet (Shopify-Vertrag wird gekündigt) */
  endedNow: boolean;
}

/**
 * Kündigung speichern (Kündigungsbutton ohne Anmeldung oder Kundenportal). Passt sie zu einem
 * laufenden Abo (Nummer und E-Mail) und ist sie ordentlich zum nächstmöglichen Termin, wirkt sie
 * sofort: zur nächsten Lieferung, frühestens zum Ende der Mindestlaufzeit bzw. des Prepaid-Blocks.
 * Sonst prüft Brandnooz. Eingangsbestätigung an den Kunden und Hinweis an Brandnooz in den Ausgang.
 */
export async function createCancellation(
  tx: Tx,
  shopId: string,
  input: CancellationInput,
  now = new Date(),
  via = "Kündigungsbutton",
  details: Record<string, unknown> = {},
): Promise<CancellationResult> {
  const email = normalizeEmail(input.email);
  const number = Number(/\d{1,9}/.exec(input.contract)?.[0] ?? Number.NaN);
  const [found] = Number.isFinite(number)
    ? await listPortalContracts(tx, { kind: "email", email }, now, number)
    : [];
  const contract = found?.contract ?? null;
  const check =
    contract && (contract.status === "active" || contract.status === "paused")
      ? cancelCheck(contract, found!.charging)
      : null;
  const apply = Boolean(check?.ok && input.kind === "ordinary" && input.effectiveDate === null);
  let endsAfterDelivery: number | null = null;
  let endedNow = false;
  if (apply && contract && check?.ok) {
    endsAfterDelivery = check.endsAfterDelivery;
    const cancelled = {
      ...contract,
      status: "cancelled" as const,
      endsAfterDelivery,
      cancelledAt: now,
      cancelReason: input.reason.trim() || null,
    };
    await tx
      .update(contracts)
      .set({
        status: "cancelled",
        cancelledAt: now,
        endsAfterDelivery,
        cancelReason: cancelled.cancelReason,
        updatedAt: now,
      })
      .where(eq(contracts.id, contract.id));
    await addEvent(tx, shopId, contract.id, "cancelled", { ...details, via, endsAfterDelivery });
    // Nichts mehr offen (und keine Abbuchung läuft): sofort beenden, Shopify-Vertrag kündigen
    if (!found!.charging && isFinished(cancelled)) {
      await dropScheduledCycle(tx, contract.id, "Gekündigt", now);
      await endContract(tx, shopId, cancelled, "Gekündigt", now);
      endedNow = true;
    }
  }
  const [row] = await tx
    .insert(cancellations)
    .values({
      shopId,
      contractId: contract?.id ?? null,
      name: input.name.trim(),
      email,
      contract: input.contract.trim(),
      kind: input.kind,
      reason: input.reason.trim(),
      effectiveDate: input.effectiveDate,
      applied: apply,
      receivedAt: now,
    })
    .returning({ id: cancellations.id });
  const settings = await getShopSettings(tx, shopId);
  const data = {
    cancellationId: row!.id,
    name: input.name.trim(),
    contract: input.contract.trim(),
    kind: input.kind,
    receivedAt: now.toISOString(),
    applied: apply,
    endsAfterDelivery,
  };
  await enqueueMail(tx, shopId, {
    contractId: contract?.id ?? null,
    template: "cancellation_confirmation",
    key: `cancellation:${row!.id}`,
    recipient: email,
    data,
  });
  if (settings.alertEmail)
    await enqueueMail(tx, shopId, {
      contractId: contract?.id ?? null,
      template: "cancellation_notification",
      key: `cancellation_notice:${row!.id}`,
      recipient: settings.alertEmail,
      data: { ...data, email, reason: input.reason.trim(), via },
    });
  return {
    cancellationId: row!.id,
    receivedAt: now,
    applied: apply,
    contractId: contract?.id ?? null,
    shopifyContractGid: contract?.shopifyContractGid ?? null,
    endsAfterDelivery,
    endedNow,
  };
}

export interface CancelChoice {
  id: string;
  label: string;
  offer: OfferView | null;
}

/** Kündigungsgründe des Shops (dazu „Anderer Grund“), je mit dem Angebot, das gerade passt */
export async function cancelChoices(
  tx: Tx,
  shopId: string,
  found: PortalContract,
  now = new Date(),
): Promise<CancelChoice[]> {
  const { cancelReasons } = await portalSettings(tx, shopId);
  return [...cancelReasons, OTHER_REASON].map((r) => ({
    id: r.id,
    label: r.label,
    offer: presentOffer(r, found.contract, found.recentOffer, now),
  }));
}

/** Kündigung im Portal mit Grund aus der Liste (bei „Anderer Grund“ der Freitext) */
export async function cancelFromPortal(
  tx: Tx,
  shopId: string,
  who: PortalIdentity,
  number: number,
  reasonId: string | null,
  note: string,
  now = new Date(),
): Promise<CancellationResult> {
  const found = await forChange(tx, who, number, now);
  const check = cancelCheck(found.contract, found.charging);
  if (!check.ok) throw new PortalError(check.reason);
  const choice =
    (await cancelChoices(tx, shopId, found, now)).find((c) => c.id === reasonId) ?? null;
  const text = note.trim().slice(0, 1000);
  const reason =
    choice && choice.id !== OTHER_REASON.id
      ? `${choice.label}${text ? `: ${text}` : ""}`
      : text || (choice?.label ?? "");
  return createCancellation(
    tx,
    shopId,
    {
      name: found.contract.giftInfo?.from ?? "",
      email: found.contract.email,
      contract: String(found.contract.number),
      kind: "ordinary",
      reason,
      effectiveDate: null,
    },
    now,
    "Kundenportal",
    choice ? { reason: choice.id, offerDeclined: choice.offer !== null } : {},
  );
}

/**
 * Angebot annehmen statt zu kündigen. Das Abo läuft weiter; im Verlauf stehen Grund und Angebot
 * (Auswertung in A7). Pause und Überspringen zählen nicht als Pause im Kalenderjahr.
 */
export async function acceptRetentionOffer(
  tx: Tx,
  shopId: string,
  who: PortalIdentity,
  number: number,
  reasonId: string,
  now = new Date(),
): Promise<PortalChange> {
  const found = await forChange(tx, who, number, now);
  const { contract } = found;
  const { cancelReasons } = await portalSettings(tx, shopId);
  const reason = cancelReasons.find((r) => r.id === reasonId);
  const view = reason ? presentOffer(reason, contract, found.recentOffer, now) : null;
  if (!reason?.offer || !view)
    throw new PortalError("Dieses Angebot gibt es nicht mehr. Du kannst trotzdem kündigen.");
  const offer = reason.offer;
  const details = { via: "Kundenportal", reason: reason.id, reasonLabel: reason.label, offer };
  const base = { contractId: contract.id, shopifyContractGid: contract.shopifyContractGid };

  if (offer.type === "discount") {
    const discount = offerDiscount(contract, offer, found.charging);
    await tx
      .update(contracts)
      .set({ retentionDiscount: discount, updatedAt: now })
      .where(eq(contracts.id, contract.id));
    // Schon angelegter, noch nicht abgebuchter Zyklus: Betrag neu (Erinnerung nannte den alten)
    const [open] = await tx
      .select()
      .from(billingCycles)
      .where(and(eq(billingCycles.contractId, contract.id), eq(billingCycles.status, "scheduled")));
    if (open)
      await tx
        .update(billingCycles)
        .set({
          amount: cycleAmount(found.lines, contract.terms, open.cycle, open.dueAt, discount),
          updatedAt: now,
        })
        .where(and(eq(billingCycles.contractId, contract.id), eq(billingCycles.cycle, open.cycle)));
    await addEvent(tx, shopId, contract.id, "retention_accepted", { ...details, discount });
    const span =
      offer.deliveries === 1
        ? `die ${discount.fromDelivery}. Lieferung`
        : `die Lieferungen ${discount.fromDelivery} bis ${discount.toDelivery}`;
    return {
      ...base,
      discount: { percent: offer.percent, cycles: offer.deliveries },
      message: `Schön, dass du bleibst! Du sparst ${offer.percent} % zusätzlich auf ${span}.`,
    };
  }
  if (offer.type === "pause" || offer.type === "skip") {
    if (found.charging)
      throw new PortalError(
        "Die nächste Lieferung wird gerade abgebucht. Bitte später noch einmal.",
      );
    const next = contract.nextBillingAt!;
    const until =
      offer.type === "pause"
        ? offerPauseUntil(contract, offer.days, now)
        : nextBillingAfter(contract.terms, next, next);
    await moveNextBilling(tx, contract, until, now, null);
    await addEvent(tx, shopId, contract.id, "retention_accepted", {
      ...details,
      from: next.toISOString(),
      until: until.toISOString(),
    });
    return {
      ...base,
      nextBillingAt: until,
      message: `Schön, dass du bleibst! Die nächste Box kommt zum ${formatDeliveryDate(until)}.`,
    };
  }
  throw new PortalError("Dieses Angebot gibt es nicht mehr. Du kannst trotzdem kündigen.");
}

/** Änderung, die nur Shopify betrifft (Adresse, Zahlungsart), im Verlauf vermerken */
export async function notePortalChange(
  tx: Tx,
  shopId: string,
  contractId: string,
  type: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await addEvent(tx, shopId, contractId, type, { via: "Kundenportal", ...details });
}

/** Nächste Lieferung, die eine Abbuchung bezahlt (für die Anzeige) */
export const upcomingDelivery = (c: Contract) => nextDelivery(c);

/* ---- Auskunft (DSGVO, Webhook customers/data_request) ---- */

export interface DataRequest {
  /** Kennung von Shopify, macht die Mail je Anfrage einmalig */
  requestId: string;
  customerGid: string | null;
  email: string | null;
}

/**
 * Alles, was die App über einen Kunden speichert (Abos mit Positionen und Verlauf, Kündigungen,
 * Mails), als Auskunft an den Händler (`alertEmail`); Shopify erwartet die Antwort binnen 30
 * Tagen vom Händler. Ohne Adresse gibt es nur das Ergebnis im Job. Zahlungsreferenzen bleiben
 * verschlüsselt und werden nur als vorhanden genannt.
 */
export async function answerDataRequest(
  tx: Tx,
  shopId: string,
  request: DataRequest,
): Promise<{ contracts: number; cancellations: number; mailedTo: string | null }> {
  const email = request.email ? normalizeEmail(request.email) : null;
  const conditions = [
    request.customerGid ? eq(contracts.shopifyCustomerGid, request.customerGid) : undefined,
    email ? sql`lower(${contracts.email}) = ${email}` : undefined,
  ].filter((c) => c !== undefined);
  if (conditions.length === 0) return { contracts: 0, cancellations: 0, mailedTo: null };
  const rows = await tx
    .select()
    .from(contracts)
    .where(conditions.length === 1 ? conditions[0] : or(...conditions))
    .orderBy(asc(contracts.number));
  const ids = rows.map((c) => c.id);
  const emails = [
    ...new Set([...(email ? [email] : []), ...rows.map((c) => normalizeEmail(c.email))]),
  ];
  const [lines, events, cancelled, sent] = await Promise.all([
    ids.length
      ? tx.select().from(contractLines).where(inArray(contractLines.contractId, ids))
      : Promise.resolve([]),
    ids.length
      ? tx
          .select()
          .from(contractEvents)
          .where(inArray(contractEvents.contractId, ids))
          .orderBy(asc(contractEvents.createdAt))
      : Promise.resolve([]),
    emails.length
      ? tx
          .select()
          .from(cancellations)
          .where(inArray(sql`lower(${cancellations.email})`, emails))
      : Promise.resolve([]),
    emails.length
      ? tx
          .select({ template: mails.template, sentTo: mails.recipient, createdAt: mails.createdAt })
          .from(mails)
          .where(inArray(sql`lower(${mails.recipient})`, emails))
      : Promise.resolve([]),
  ]);
  const report = {
    contracts: rows.map((c) => ({
      number: c.number,
      email: c.email,
      status: c.status,
      plan: c.terms.name,
      startedAt: c.startedAt.toISOString(),
      nextBillingAt: c.nextBillingAt?.toISOString() ?? null,
      deliveries: c.deliveries,
      cancelledAt: c.cancelledAt?.toISOString() ?? null,
      cancelReason: c.cancelReason,
      paymentProvider: c.billingProvider,
      paymentReferenceStored: c.paymentRefEncrypted !== null,
      gift: c.giftInfo,
      lines: lines
        .filter((l) => l.contractId === c.id)
        .map((l) => ({ title: l.title, quantity: l.quantity })),
      history: events
        .filter((e) => e.contractId === c.id)
        .map((e) => ({ at: e.createdAt.toISOString(), type: e.type, by: e.actor })),
    })),
    cancellations: cancelled.map((k) => ({
      receivedAt: k.receivedAt.toISOString(),
      name: k.name,
      email: k.email,
      contract: k.contract,
      kind: k.kind,
      reason: k.reason,
    })),
    mails: sent.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
  };
  const { alertEmail } = await getShopSettings(tx, shopId);
  if (alertEmail)
    await enqueueMail(tx, shopId, {
      contractId: null,
      template: "customer_data_request",
      key: `data_request:${request.requestId}`,
      recipient: alertEmail,
      data: { customer: { id: request.customerGid, email: request.email }, report },
    });
  return {
    contracts: rows.length,
    cancellations: cancelled.length,
    mailedTo: alertEmail ?? null,
  };
}
