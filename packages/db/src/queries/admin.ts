/*
 * Quelle: wawisys packages/db/src/queries/subscription-admin.ts, subscription-planning.ts
 * (projectDeliveries, paymentCalendar) und subscription-metrics.ts, Stand 03.12.2026.
 * Abo-App: shop_id statt tenant_id; Kunden, Bestellungen und Artikel liegen in Shopify (nur GIDs).
 * Pausieren durch den Shop heißt „bis auf Weiteres“ (Status paused, wie nach einem Fehlschlag);
 * im Portal verschiebt Pausieren nur den Termin. Was Shopify betrifft (Status, Termin), geben die
 * Aktionen zurück – die App zieht es per Job nach. Neu: Erstattung bei Weg B, Kündigung einem Abo
 * zuordnen, Vorausschau mit Stichtag. Ohne Preisänderung je Position, Intervallwechsel, Abo von Hand
 * anlegen und Bestätigung erneut senden (folgen bei Bedarf).
 */
import {
  addMonths,
  atBerlinDay,
  berlinDay,
  cancellationEffectiveAfter,
  cohorts,
  isFinished,
  monthKey,
  monthlySeries,
  monthlyValue,
  nextDelivery,
  projectBillings,
  reasonCounts,
  type CancelReason,
  type CohortRow,
  type MonthRow,
} from "@bnz-abo/core";
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, lte, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../client.js";
import {
  billingCycles,
  cancellations,
  contractEvents,
  contractLines,
  contracts,
  mailTemplates,
  mails,
  plans,
  refunds,
} from "../schema/index.js";
import type { BillingProvider, Contract } from "./contracts.js";
import { getShopSettings } from "./editions.js";
import { PortalError, normalizeEmail } from "./portal.js";
import { endContract, enqueueMail, type ContractStatusAction } from "./renewals.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function byContractId<T extends { contractId: string }>(rows: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) map.set(row.contractId, [...(map.get(row.contractId) ?? []), row]);
  return map;
}

export const CONTRACT_STATUSES = ["active", "paused", "cancelled", "ended", "failed"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];
export const BILLING_PROVIDERS = ["shopify", "adyen", "gocardless", "paypal_direct"] as const;

/** Wer im Admin handelt: Shopify-Mitarbeiter aus dem Session-Token („sub“), sonst unbekannt */
export interface Staff {
  staffId: string | null;
}

/** Ergebnis einer Aktion: was die App danach in Shopify nachziehen muss */
export interface AdminChange {
  contractId: string;
  shopifyContractGid: string | null;
  message: string;
  /** Status des Shopify-Vertrags ändern */
  shopifyStatus?: ContractStatusAction;
  /** Termin der nächsten Abbuchung im Shopify-Vertrag */
  nextBillingAt?: Date;
  /** Planer sofort laufen lassen (z. B. Wiederholung jetzt) */
  planNow?: boolean;
}

/* ---- Liste ---- */

export interface ContractFilter {
  /** Abo-Nummer, E-Mail, Artikel oder SKU */
  q?: string;
  status?: ContractStatus;
  planId?: string;
  provider?: BillingProvider;
  /** Nächste Abbuchung in so vielen Tagen (0 = heute) */
  dueWithinDays?: number;
  /** Nächste Abbuchung an diesem Berliner Tag (JJJJ-MM-TT) */
  dueOn?: string;
  /** Nur mit ungeprüfter Kündigung */
  review?: boolean;
  /** Nur mit Zahlungsproblem (Fehlversuch, gescheitert, Rücklastschrift) */
  problem?: boolean;
}

export interface ContractRow {
  id: string;
  number: number;
  status: ContractStatus;
  email: string;
  shopifyCustomerGid: string | null;
  shopifyContractGid: string | null;
  planName: string;
  provider: BillingProvider;
  billingFrom: string | null;
  startedAt: Date;
  nextBillingAt: Date | null;
  deliveries: number;
  cancelledAt: Date | null;
  endsAfterDelivery: number | null;
  cancelReason: string | null;
  items: string;
  openReview: boolean;
  problem: boolean;
}

/**
 * Ungeprüfte Kündigung (Kündigungsbutton, nicht sofort wirksam, noch nicht entschieden). Spalten
 * ausdrücklich mit Tabelle – im Select schreibt Drizzle sonst nur „id“.
 */
const openReview = sql`exists (select 1 from cancellations k
  where k.contract_id = contracts.id and not k.applied and k.decision is null)`;

/** Zahlungsproblem: gescheitert, Fehlversuch mit offener Wiederholung, Rücklastschrift (pausiert) */
const problem = sql`(contracts.status = 'failed'
  or (contracts.status in ('active', 'paused') and exists (select 1 from billing_cycles y
    where y.contract_id = contracts.id
      and (y.status = 'failed' or (y.status = 'scheduled' and y.attempts > 0))))
  or (contracts.status = 'paused' and exists (select 1 from billing_cycles y
    where y.contract_id = contracts.id and y.charged_back_at is not null)))`;

const items = sql<string>`(select string_agg(l.quantity || ' × ' || l.title, ', ' order by l.position)
  from contract_lines l where l.contract_id = contracts.id)`;

function filterWhere(filter: ContractFilter, now: Date): SQL | undefined {
  const q = filter.q?.trim();
  const number = q && /^\d{1,9}$/.test(q) ? Number(q) : null;
  const like = q ? `%${q.toLowerCase().replace(/[%_\\]/g, "\\$&")}%` : null;
  const dueOn = filter.dueOn
    ? atBerlinDay(filter.dueOn, new Date("2000-01-01T00:00:00+01:00"))
    : null;
  const running = inArray(contracts.status, ["active", "cancelled"]);
  return and(
    filter.status ? eq(contracts.status, filter.status) : undefined,
    filter.planId ? eq(contracts.planId, filter.planId) : undefined,
    filter.provider ? eq(contracts.billingProvider, filter.provider) : undefined,
    filter.dueWithinDays !== undefined
      ? and(
          running,
          lte(
            contracts.nextBillingAt,
            new Date(now.getTime() + (filter.dueWithinDays + 1) * DAY_MS),
          ),
        )
      : undefined,
    dueOn
      ? and(
          running,
          gte(contracts.nextBillingAt, dueOn),
          lt(contracts.nextBillingAt, new Date(dueOn.getTime() + DAY_MS)),
        )
      : undefined,
    filter.review ? openReview : undefined,
    filter.problem ? problem : undefined,
    like
      ? sql`(${number !== null ? sql`contracts.number = ${number} or ` : sql``}lower(contracts.email) like ${like}
          or exists (select 1 from contract_lines l where l.contract_id = contracts.id
            and (lower(l.title) like ${like} or lower(l.sku) like ${like})))`
      : undefined,
  );
}

export async function listContracts(
  tx: Tx,
  filter: ContractFilter = {},
  now = new Date(),
  limit = 200,
): Promise<ContractRow[]> {
  const due = filter.dueWithinDays !== undefined || filter.dueOn !== undefined;
  const rows = await tx
    .select({
      contract: contracts,
      items,
      openReview: sql<boolean>`${openReview}`,
      problem: sql<boolean>`${problem}`,
    })
    .from(contracts)
    .where(filterWhere(filter, now))
    .orderBy(due ? asc(contracts.nextBillingAt) : desc(contracts.number))
    .limit(limit);
  return rows.map(({ contract: c, ...r }) => ({
    id: c.id,
    number: c.number,
    status: c.status,
    email: c.email,
    shopifyCustomerGid: c.shopifyCustomerGid,
    shopifyContractGid: c.shopifyContractGid,
    planName: c.terms.name,
    provider: c.billingProvider,
    billingFrom: c.billingFrom,
    startedAt: c.startedAt,
    nextBillingAt: c.nextBillingAt,
    deliveries: c.deliveries,
    cancelledAt: c.cancelledAt,
    endsAfterDelivery: c.endsAfterDelivery,
    cancelReason: c.cancelReason,
    items: r.items ?? "",
    openReview: r.openReview,
    problem: r.problem,
  }));
}

export interface ContractCounts {
  byStatus: Record<ContractStatus, number>;
  review: number;
  problem: number;
  /** Ohne Stichtag: die Altplattform rechnet noch ab */
  legacy: number;
}

export async function contractCounts(tx: Tx): Promise<ContractCounts> {
  const rows = await tx
    .select({ status: contracts.status, n: sql<number>`count(*)::int` })
    .from(contracts)
    .groupBy(contracts.status);
  const [extra] = await tx
    .select({
      review: sql<number>`count(*) filter (where ${openReview})::int`,
      problem: sql<number>`count(*) filter (where ${problem})::int`,
      legacy: sql<number>`count(*) filter (where contracts.billing_from is null
        and contracts.status in ('active', 'paused', 'cancelled'))::int`,
    })
    .from(contracts);
  const byStatus = Object.fromEntries(CONTRACT_STATUSES.map((s) => [s, 0])) as Record<
    ContractStatus,
    number
  >;
  for (const r of rows) byStatus[r.status] = r.n;
  return {
    byStatus,
    review: extra?.review ?? 0,
    problem: extra?.problem ?? 0,
    legacy: extra?.legacy ?? 0,
  };
}

/** Kündigungen, die Brandnooz prüfen muss (auch ohne passendes Abo), älteste zuerst */
export async function openCancellations(tx: Tx) {
  return tx
    .select()
    .from(cancellations)
    .where(and(eq(cancellations.applied, false), sql`${cancellations.decision} is null`))
    .orderBy(asc(cancellations.receivedAt))
    .limit(200);
}

/* ---- Detail ---- */

export async function getContractDetail(tx: Tx, id: string) {
  const [contract] = await tx.select().from(contracts).where(eq(contracts.id, id));
  if (!contract) return null;
  const [plan] = contract.planId
    ? await tx.select({ name: plans.name }).from(plans).where(eq(plans.id, contract.planId))
    : [];
  const lines = await tx
    .select()
    .from(contractLines)
    .where(eq(contractLines.contractId, id))
    .orderBy(asc(contractLines.position));
  const cycles = await tx
    .select()
    .from(billingCycles)
    .where(eq(billingCycles.contractId, id))
    .orderBy(desc(billingCycles.cycle));
  const events = await tx
    .select()
    .from(contractEvents)
    .where(eq(contractEvents.contractId, id))
    .orderBy(desc(contractEvents.createdAt))
    .limit(200);
  const cancels = await tx
    .select()
    .from(cancellations)
    .where(eq(cancellations.contractId, id))
    .orderBy(desc(cancellations.receivedAt));
  const mailRows = await tx
    .select()
    .from(mails)
    .where(eq(mails.contractId, id))
    .orderBy(desc(mails.createdAt))
    .limit(50);
  const refundRows = await tx
    .select()
    .from(refunds)
    .where(eq(refunds.contractId, id))
    .orderBy(desc(refunds.createdAt));
  return {
    contract,
    planName: plan?.name ?? null,
    lines,
    cycles,
    events,
    cancellations: cancels,
    mails: mailRows,
    refunds: refundRows,
    charging: cycles.some((c) => c.status === "charging"),
    openCycle: cycles.find((c) => c.status === "scheduled" || c.status === "charging") ?? null,
  };
}

export type ContractDetail = NonNullable<Awaited<ReturnType<typeof getContractDetail>>>;

/* ---- Aktionen ---- */

async function lockContract(tx: Tx, id: string): Promise<Contract> {
  const [contract] = await tx.select().from(contracts).where(eq(contracts.id, id)).for("update");
  if (!contract) throw new PortalError("Abo nicht gefunden.");
  return contract;
}

async function isCharging(tx: Tx, contractId: string): Promise<boolean> {
  const [row] = await tx
    .select({ cycle: billingCycles.cycle })
    .from(billingCycles)
    .where(and(eq(billingCycles.contractId, contractId), eq(billingCycles.status, "charging")));
  return Boolean(row);
}

const CHARGING =
  "Die nächste Lieferung wird gerade abgebucht. Bitte warten, bis das Ergebnis da ist.";

/** Noch nicht abgebuchten Zyklus auslassen – der Planer öffnet ihn zum neuen Termin wieder */
async function skipOpenCycle(tx: Tx, contractId: string, reason: string, now: Date) {
  await tx
    .update(billingCycles)
    .set({ status: "skipped", lastError: reason, retryAt: null, updatedAt: now })
    .where(and(eq(billingCycles.contractId, contractId), eq(billingCycles.status, "scheduled")));
}

async function merchantEvent(
  tx: Tx,
  shopId: string,
  contractId: string,
  staff: Staff,
  type: string,
  details: Record<string, unknown> = {},
) {
  await tx.insert(contractEvents).values({
    shopId,
    contractId,
    type,
    actor: "merchant",
    details: { via: "Admin", staffId: staff.staffId, ...details },
  });
}

async function changeMail(tx: Tx, shopId: string, contract: Contract, change: string, now: Date) {
  await enqueueMail(tx, shopId, {
    contractId: contract.id,
    template: "subscription_changed",
    key: `changed:${now.toISOString()}`,
    recipient: contract.email,
    data: { change, by: "merchant" },
  });
}

const dateText = (date: Date) =>
  date.toLocaleDateString("de-DE", { dateStyle: "long", timeZone: "Europe/Berlin" });

/** Termin aus einem Datumsfeld: Uhrzeit wie bisher (Abbuchung früh am Morgen), nie in der Vergangenheit */
function dayToDate(day: string, timeOf: Date | null, now: Date): Date {
  const at = atBerlinDay(day, timeOf ?? new Date("2000-01-01T06:00:00+01:00"));
  if (!at) throw new PortalError("Bitte ein gültiges Datum angeben.");
  if (at.getTime() <= now.getTime())
    throw new PortalError("Der Termin muss in der Zukunft liegen.");
  return at;
}

const base = (c: Contract) => ({ contractId: c.id, shopifyContractGid: c.shopifyContractGid });

/** Bis auf Weiteres pausieren: nichts wird abgebucht, bis der Shop fortsetzt */
export async function pauseByMerchant(
  tx: Tx,
  shopId: string,
  id: string,
  staff: Staff,
  now = new Date(),
): Promise<AdminChange> {
  const contract = await lockContract(tx, id);
  if (contract.status !== "active")
    throw new PortalError("Nur ein laufendes Abo lässt sich pausieren.");
  if (await isCharging(tx, id)) throw new PortalError(CHARGING);
  await skipOpenCycle(tx, id, "Pausiert im Admin", now);
  await tx
    .update(contracts)
    .set({ status: "paused", pausedUntil: null, updatedAt: now })
    .where(eq(contracts.id, id));
  await merchantEvent(tx, shopId, id, staff, "paused", { until: null });
  await changeMail(
    tx,
    shopId,
    contract,
    "Dein Abo ist bis auf Weiteres pausiert. Es wird nichts abgebucht und nichts verschickt, bis wir es wieder fortsetzen.",
    now,
  );
  return { ...base(contract), shopifyStatus: "pause", message: `Abo ${contract.number} pausiert.` };
}

/**
 * Pausiertes oder nach Fehlschlag gestopptes Abo fortsetzen: nächste Abbuchung am gewählten Tag.
 * Eine ausgefallene Lieferung öffnet der Planer zum neuen Termin wieder (gleiche Lieferung).
 */
export async function resumeByMerchant(
  tx: Tx,
  shopId: string,
  id: string,
  day: string,
  staff: Staff,
  now = new Date(),
): Promise<AdminChange> {
  const contract = await lockContract(tx, id);
  if (contract.status !== "paused" && contract.status !== "failed")
    throw new PortalError("Das Abo ist nicht pausiert.");
  const at = dayToDate(day, contract.nextBillingAt, now);
  await tx
    .update(contracts)
    .set({ status: "active", pausedUntil: null, nextBillingAt: at, updatedAt: now })
    .where(eq(contracts.id, id));
  await merchantEvent(tx, shopId, id, staff, "resumed", {
    from: contract.status,
    next: at.toISOString(),
  });
  await changeMail(
    tx,
    shopId,
    contract,
    `Dein Abo läuft wieder. Die nächste Abbuchung ist am ${dateText(at)}.`,
    now,
  );
  return {
    ...base(contract),
    shopifyStatus: "activate",
    nextBillingAt: at,
    message: `Abo ${contract.number} läuft wieder, nächste Abbuchung am ${dateText(at)}.`,
  };
}

/** Nächste Abbuchung auf einen anderen Tag legen; der Takt läuft von dort weiter */
export async function rescheduleByMerchant(
  tx: Tx,
  shopId: string,
  id: string,
  day: string,
  staff: Staff,
  now = new Date(),
): Promise<AdminChange> {
  const contract = await lockContract(tx, id);
  if ((contract.status !== "active" && contract.status !== "cancelled") || !contract.nextBillingAt)
    throw new PortalError("Dieses Abo hat keine weitere Abbuchung.");
  if (await isCharging(tx, id)) throw new PortalError(CHARGING);
  const at = dayToDate(day, contract.nextBillingAt, now);
  await skipOpenCycle(tx, id, "Verschoben im Admin", now);
  await tx.update(contracts).set({ nextBillingAt: at, updatedAt: now }).where(eq(contracts.id, id));
  await merchantEvent(tx, shopId, id, staff, "rescheduled", {
    from: contract.nextBillingAt.toISOString(),
    to: at.toISOString(),
  });
  await changeMail(
    tx,
    shopId,
    contract,
    `Deine nächste Abbuchung ist jetzt am ${dateText(at)} (bisher ${dateText(contract.nextBillingAt)}).`,
    now,
  );
  return {
    ...base(contract),
    nextBillingAt: at,
    message: `Abo ${contract.number}: nächste Abbuchung am ${dateText(at)}.`,
  };
}

export type MerchantCancelMode = "regular" | "now";

/**
 * Wirksame Kündigung eintragen: endet nach `endsAfter` Lieferungen. Ist dann nichts mehr offen,
 * endet das Abo sofort (Shopify-Vertrag wird per Job gekündigt).
 */
async function applyCancellation(
  tx: Tx,
  shopId: string,
  contract: Contract,
  endsAfter: number,
  reason: string,
  staff: Staff,
  details: Record<string, unknown>,
  charging: boolean,
  now: Date,
): Promise<{ endedNow: boolean }> {
  const cancelled = {
    ...contract,
    status: "cancelled" as const,
    cancelledAt: contract.cancelledAt ?? now,
    endsAfterDelivery: endsAfter,
    cancelReason: reason.trim() || contract.cancelReason,
  };
  await tx
    .update(contracts)
    .set({
      status: "cancelled",
      cancelledAt: cancelled.cancelledAt,
      endsAfterDelivery: endsAfter,
      cancelReason: cancelled.cancelReason,
      updatedAt: now,
    })
    .where(eq(contracts.id, contract.id));
  await merchantEvent(tx, shopId, contract.id, staff, "cancelled", {
    ...details,
    endsAfterDelivery: endsAfter,
    reason: reason.trim(),
  });
  if (!charging && isFinished(cancelled)) {
    await skipOpenCycle(tx, contract.id, "Gekündigt", now);
    await endContract(tx, shopId, cancelled, "Gekündigt", now);
    return { endedNow: true };
  }
  return { endedNow: false };
}

/**
 * Kündigung durch den Shop. „regular“: zum nächstmöglichen Termin (Mindestlaufzeit, bezahlter
 * Prepaid-Block). „now“: keine weitere Lieferung. Ein pausiertes Abo endet immer sofort – sonst
 * würde der Planer es zur Mindestlaufzeit wieder abbuchen.
 */
export async function cancelByMerchant(
  tx: Tx,
  shopId: string,
  id: string,
  mode: MerchantCancelMode,
  reason: string,
  staff: Staff,
  now = new Date(),
): Promise<AdminChange> {
  const contract = await lockContract(tx, id);
  if (contract.status === "ended" || contract.status === "failed")
    throw new PortalError("Dieses Abo läuft nicht mehr.");
  if (contract.status === "cancelled" && mode === "regular")
    throw new PortalError("Das Abo ist schon gekündigt.");
  const charging = await isCharging(tx, id);
  const immediate = mode === "now" || contract.status === "paused";
  if (immediate && charging) throw new PortalError(CHARGING);
  const delivered = charging ? nextDelivery(contract) : contract.deliveries;
  const endsAfter = immediate
    ? contract.deliveries
    : cancellationEffectiveAfter(contract.terms, delivered, contract.prepaidThrough);
  const { endedNow } = await applyCancellation(
    tx,
    shopId,
    contract,
    endsAfter,
    reason,
    staff,
    { mode: immediate ? "now" : "regular" },
    charging,
    now,
  );
  if (!endedNow)
    await changeMail(
      tx,
      shopId,
      contract,
      `Wir haben dein Abo gekündigt. Es endet nach der ${endsAfter}. Lieferung.`,
      now,
    );
  return {
    ...base(contract),
    message: endedNow
      ? `Abo ${contract.number} ist beendet.`
      : `Abo ${contract.number} gekündigt, endet nach der ${endsAfter}. Lieferung.`,
  };
}

/** Zugestellte Lieferungen vor dem Wunschtermin (Kündigungsbutton mit Datum) */
function deliveriesBefore(contract: Contract, day: string): number {
  const end = atBerlinDay(day, new Date("2000-01-01T00:00:00+01:00"));
  if (!end) return contract.deliveries;
  return (
    nextDelivery(contract) -
    1 +
    projectBillings(contract, [], new Date(end.getTime() - 1), false).length
  );
}

/**
 * Kündigung aus dem Kündigungsbutton entscheiden, die nicht sofort griff (außerordentlich, mit
 * Datum oder ohne passendes Abo). Übernehmen: ordentlich zum nächstmöglichen Termin bzw. zum
 * Wunschtermin, außerordentlich sofort. Passt sie zu keinem Abo, ordnet der Shop sie über die
 * Nummer zu. Ablehnen nur mit Begründung – sie steht in der Mail an den Kunden.
 */
export async function decideCancellation(
  tx: Tx,
  shopId: string,
  cancellationId: string,
  decision: "accepted" | "rejected",
  note: string,
  contractNumber: number | null,
  staff: Staff,
  now = new Date(),
): Promise<{ message: string; change: AdminChange | null }> {
  const [cancellation] = await tx
    .select()
    .from(cancellations)
    .where(eq(cancellations.id, cancellationId))
    .for("update");
  if (!cancellation) throw new PortalError("Kündigung nicht gefunden.");
  if (cancellation.applied || cancellation.decision)
    throw new PortalError("Diese Kündigung ist schon erledigt.");
  let contractId = cancellation.contractId;
  if (!contractId && contractNumber !== null) {
    const [found] = await tx
      .select({ id: contracts.id })
      .from(contracts)
      .where(eq(contracts.number, contractNumber));
    if (!found) throw new PortalError(`Abo ${contractNumber} gibt es nicht.`);
    contractId = found.id;
  }
  if (decision === "accepted" && !contractId)
    throw new PortalError("Bitte die Abo-Nummer angeben, zu der die Kündigung gehört.");
  if (decision === "rejected" && note.trim() === "")
    throw new PortalError("Bitte einen Grund für die Ablehnung angeben – er steht in der Mail.");

  let change: AdminChange | null = null;
  let endsAfterDelivery: number | null = null;
  if (decision === "accepted" && contractId) {
    const contract = await lockContract(tx, contractId);
    if (
      contract.status === "active" ||
      contract.status === "paused" ||
      contract.status === "cancelled"
    ) {
      const charging = await isCharging(tx, contract.id);
      const immediate = cancellation.kind === "extraordinary" || contract.status === "paused";
      if (immediate && charging) throw new PortalError(CHARGING);
      const delivered = charging ? nextDelivery(contract) : contract.deliveries;
      const earliest = cancellationEffectiveAfter(
        contract.terms,
        delivered,
        contract.prepaidThrough,
      );
      endsAfterDelivery = immediate
        ? contract.deliveries
        : cancellation.effectiveDate
          ? Math.max(earliest, deliveriesBefore(contract, cancellation.effectiveDate))
          : earliest;
      const { endedNow } = await applyCancellation(
        tx,
        shopId,
        contract,
        endsAfterDelivery,
        cancellation.reason,
        staff,
        { cancellationId, kind: cancellation.kind },
        charging,
        now,
      );
      change = {
        ...base(contract),
        message: endedNow
          ? `Abo ${contract.number} ist beendet.`
          : `Abo ${contract.number} endet nach der ${endsAfterDelivery}. Lieferung.`,
      };
    }
  } else if (contractId) {
    await merchantEvent(tx, shopId, contractId, staff, "cancellation_rejected", {
      cancellationId,
      note: note.trim(),
    });
  }
  await tx
    .update(cancellations)
    .set({ contractId, decision, decidedAt: now, decisionNote: note.trim() || null })
    .where(eq(cancellations.id, cancellationId));
  await enqueueMail(tx, shopId, {
    contractId,
    template: "cancellation_decided",
    key: `cancellation_decided:${cancellationId}`,
    recipient: normalizeEmail(cancellation.email),
    data: {
      cancellationId,
      name: cancellation.name,
      decision,
      note: note.trim(),
      endsAfterDelivery,
      receivedAt: cancellation.receivedAt.toISOString(),
    },
  });
  return {
    change,
    message:
      decision === "accepted"
        ? (change?.message ?? "Kündigung übernommen.")
        : "Kündigung abgelehnt, der Kunde bekommt eine Mail.",
  };
}

/** Fehlgeschlagene Abbuchung nicht erst zum geplanten Termin, sondern jetzt erneut versuchen */
export async function retryNow(
  tx: Tx,
  shopId: string,
  id: string,
  staff: Staff,
  now = new Date(),
): Promise<AdminChange> {
  const contract = await lockContract(tx, id);
  const [cycle] = await tx
    .update(billingCycles)
    .set({ retryAt: now, updatedAt: now })
    .where(
      and(
        eq(billingCycles.contractId, id),
        eq(billingCycles.status, "scheduled"),
        sql`${billingCycles.attempts} > 0`,
      ),
    )
    .returning({ cycle: billingCycles.cycle });
  if (!cycle)
    throw new PortalError(
      "Es steht keine Wiederholung an. Nach dem letzten Fehlversuch das Abo fortsetzen.",
    );
  await merchantEvent(tx, shopId, id, staff, "retry_now", { cycle: cycle.cycle });
  return {
    ...base(contract),
    planNow: true,
    message: `Abo ${contract.number}: Abbuchung wird jetzt erneut versucht.`,
  };
}

/** Im Verlauf vermerken, was die App direkt in Shopify auslöst (z. B. Update-Mail Zahlungsart) */
export async function noteMerchantAction(
  tx: Tx,
  shopId: string,
  id: string,
  type: string,
  staff: Staff,
  details: Record<string, unknown> = {},
): Promise<Contract> {
  const contract = await lockContract(tx, id);
  await merchantEvent(tx, shopId, id, staff, type, details);
  return contract;
}

/* ---- Erstattung (Weg B) ---- */

export type Refund = typeof refunds.$inferSelect;

/**
 * Erstattung einer bezahlten Abbuchung beim Anbieter beauftragen (höchstens der abgebuchte Betrag
 * abzüglich früherer Erstattungen). Weg A erstattet der Händler in der Shopify-Bestellung.
 */
export async function requestRefund(
  tx: Tx,
  shopId: string,
  input: { contractId: string; cycle: number; amount: number; reason: string },
  staff: Staff,
  now = new Date(),
): Promise<Refund> {
  const contract = await lockContract(tx, input.contractId);
  if (contract.billingProvider === "shopify")
    throw new PortalError("Abbuchungen über Shopify erstattest du in der Bestellung in Shopify.");
  if (!Number.isInteger(input.amount) || input.amount <= 0)
    throw new PortalError("Bitte einen Betrag über 0 angeben.");
  const [cycle] = await tx
    .select()
    .from(billingCycles)
    .where(and(eq(billingCycles.contractId, contract.id), eq(billingCycles.cycle, input.cycle)));
  if (!cycle || cycle.status !== "paid" || !cycle.providerPaymentId)
    throw new PortalError("Diese Lieferung ist nicht bezahlt – nichts zu erstatten.");
  if (cycle.chargedBackAt)
    throw new PortalError(
      "Für diese Lieferung gab es eine Rücklastschrift – das Geld ist schon zurück.",
    );
  const [done] = await tx
    .select({ sum: sql<number>`coalesce(sum(${refunds.amount}), 0)::int` })
    .from(refunds)
    .where(
      and(
        eq(refunds.contractId, contract.id),
        eq(refunds.cycle, input.cycle),
        inArray(refunds.status, ["pending", "done"]),
      ),
    );
  const left = cycle.amount - (done?.sum ?? 0);
  if (input.amount > left)
    throw new PortalError(
      left <= 0
        ? "Diese Lieferung ist schon vollständig erstattet."
        : `Höchstens ${(left / 100).toFixed(2).replace(".", ",")} € sind noch offen.`,
    );
  const [refund] = await tx
    .insert(refunds)
    .values({
      shopId,
      contractId: contract.id,
      cycle: input.cycle,
      amount: input.amount,
      reason: input.reason.trim().slice(0, 500),
      staffId: staff.staffId,
      createdAt: now,
    })
    .returning();
  await merchantEvent(tx, shopId, contract.id, staff, "refund_requested", {
    refundId: refund!.id,
    cycle: input.cycle,
    amount: input.amount,
    reason: input.reason.trim(),
  });
  return refund!;
}

/** Erstattung mit Zahlung und Anbieter für den Job */
export async function getRefundForJob(tx: Tx, refundId: string) {
  const [row] = await tx
    .select({ refund: refunds, contract: contracts, paymentId: billingCycles.providerPaymentId })
    .from(refunds)
    .innerJoin(contracts, eq(contracts.id, refunds.contractId))
    .innerJoin(
      billingCycles,
      and(eq(billingCycles.contractId, refunds.contractId), eq(billingCycles.cycle, refunds.cycle)),
    )
    .where(eq(refunds.id, refundId))
    .for("update", { of: refunds });
  return row ?? null;
}

/** Ergebnis vom Anbieter eintragen */
export async function finishRefund(
  tx: Tx,
  refund: Refund,
  result: { refundId: string } | { error: string },
  now = new Date(),
): Promise<void> {
  const ok = "refundId" in result;
  await tx
    .update(refunds)
    .set({
      status: ok ? "done" : "failed",
      providerRefundId: ok ? result.refundId : null,
      error: ok ? null : result.error,
      finishedAt: now,
    })
    .where(eq(refunds.id, refund.id));
  await tx.insert(contractEvents).values({
    shopId: refund.shopId,
    contractId: refund.contractId,
    type: ok ? "refunded" : "refund_failed",
    actor: "system",
    details: {
      refundId: refund.id,
      cycle: refund.cycle,
      amount: refund.amount,
      ...(ok ? { providerRefundId: result.refundId } : { error: result.error }),
    },
  });
}

/* ---- Massenaktionen ---- */

export const ADMIN_BULK_LIMIT = 500;

export type BulkAction =
  | { action: "pause" }
  | { action: "resume"; day: string }
  | { action: "shift"; days: number }
  | { action: "cancel"; reason: string };

export interface BulkPreview {
  id: string;
  number: number;
  email: string;
  /** Wird geändert (sonst übersprungen, mit Grund) */
  ok: boolean;
  note: string;
}

const shortDay = (d: Date) =>
  d.toLocaleDateString("de-DE", { dateStyle: "medium", timeZone: "Europe/Berlin" });

function shifted(c: Contract, days: number): Date {
  return new Date(c.nextBillingAt!.getTime() + days * DAY_MS);
}

/** Was mit jedem gewählten Abo passiert – ohne etwas zu ändern */
export async function previewBulk(
  tx: Tx,
  ids: string[],
  bulk: BulkAction,
  now = new Date(),
): Promise<BulkPreview[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select()
    .from(contracts)
    .where(inArray(contracts.id, ids.slice(0, ADMIN_BULK_LIMIT)))
    .orderBy(asc(contracts.number));
  const charging = new Set(
    (
      await tx
        .select({ id: billingCycles.contractId })
        .from(billingCycles)
        .where(and(inArray(billingCycles.contractId, ids), eq(billingCycles.status, "charging")))
    ).map((r) => r.id),
  );
  return rows.map((c) => {
    const row = { id: c.id, number: c.number, email: c.email };
    const skip = (note: string) => ({ ...row, ok: false, note });
    const running = (c.status === "active" || c.status === "cancelled") && c.nextBillingAt;
    switch (bulk.action) {
      case "pause":
        if (c.status !== "active") return skip("läuft nicht");
        if (charging.has(c.id)) return skip("wird gerade abgebucht");
        return { ...row, ok: true, note: "pausiert bis auf Weiteres" };
      case "resume": {
        if (c.status !== "paused" && c.status !== "failed") return skip("nicht pausiert");
        const at = atBerlinDay(bulk.day, c.nextBillingAt ?? new Date("2000-01-01T06:00:00+01:00"));
        if (!at || at <= now) return skip("Termin liegt nicht in der Zukunft");
        return { ...row, ok: true, note: `läuft wieder ab ${shortDay(at)}` };
      }
      case "shift": {
        if (!running) return skip("keine weitere Abbuchung");
        if (charging.has(c.id)) return skip("wird gerade abgebucht");
        const to = shifted(c, bulk.days);
        if (to.getTime() <= now.getTime() + DAY_MS) return skip("neuer Termin läge vor morgen");
        return { ...row, ok: true, note: `${shortDay(c.nextBillingAt!)} → ${shortDay(to)}` };
      }
      case "cancel": {
        if (c.status === "ended" || c.status === "failed") return skip("läuft nicht mehr");
        if (c.status === "cancelled") return skip("schon gekündigt");
        if (c.status === "paused") return { ...row, ok: true, note: "endet sofort (pausiert)" };
        const after = cancellationEffectiveAfter(
          c.terms,
          charging.has(c.id) ? nextDelivery(c) : c.deliveries,
          c.prepaidThrough,
        );
        return {
          ...row,
          ok: true,
          note: after <= c.deliveries ? "endet sofort" : `endet nach der ${after}. Lieferung`,
        };
      }
    }
  });
}

/** Eine Massenaktion auf ein Abo anwenden (der Job ruft das je Abo in einem Savepoint auf) */
export async function applyBulk(
  tx: Tx,
  shopId: string,
  id: string,
  bulk: BulkAction,
  staff: Staff,
  now = new Date(),
): Promise<AdminChange> {
  switch (bulk.action) {
    case "pause":
      return pauseByMerchant(tx, shopId, id, staff, now);
    case "resume":
      return resumeByMerchant(tx, shopId, id, bulk.day, staff, now);
    case "shift": {
      const contract = await lockContract(tx, id);
      if (!contract.nextBillingAt) throw new PortalError("Dieses Abo hat keine weitere Abbuchung.");
      return rescheduleByMerchant(
        tx,
        shopId,
        id,
        berlinDay(shifted(contract, bulk.days)),
        staff,
        now,
      );
    }
    case "cancel":
      return cancelByMerchant(tx, shopId, id, "regular", bulk.reason, staff, now);
  }
}

/* ---- Kalender und Prognose ---- */

export interface ProjectedEntry {
  contractId: string;
  number: number;
  provider: BillingProvider;
  delivery: number;
  date: Date;
  amount: number;
  byApp: boolean;
}

/** Alle vorausgerechneten Abbuchungen laufender Abos bis `until` (ohne offene Zyklen) */
export async function projectAll(tx: Tx, until: Date): Promise<ProjectedEntry[]> {
  const running = await tx
    .select()
    .from(contracts)
    .where(
      and(
        inArray(contracts.status, ["active", "cancelled"]),
        isNotNull(contracts.nextBillingAt),
        lte(contracts.nextBillingAt, until),
      ),
    );
  if (running.length === 0) return [];
  const ids = running.map((c) => c.id);
  const lines = await tx.select().from(contractLines).where(inArray(contractLines.contractId, ids));
  const open = new Set(
    (
      await tx
        .select({ id: billingCycles.contractId })
        .from(billingCycles)
        .where(
          and(
            inArray(billingCycles.contractId, ids),
            inArray(billingCycles.status, ["scheduled", "charging"]),
          ),
        )
    ).map((r) => r.id),
  );
  const byContract = byContractId(lines);
  return running.flatMap((c) =>
    projectBillings(c, byContract.get(c.id) ?? [], until, open.has(c.id)).map((p) => ({
      contractId: c.id,
      number: c.number,
      provider: c.billingProvider,
      ...p,
    })),
  );
}

export interface DayBucket {
  count: number;
  sum: number;
}

export interface CalendarDay {
  day: string;
  /** Vorausgerechnet (noch kein Zyklus), davon `legacy` vor dem Stichtag (Altplattform) */
  planned: DayBucket;
  legacy: DayBucket;
  /** Zyklus angelegt, Abbuchung steht aus bzw. läuft */
  open: DayBucket;
  paid: DayBucket;
  failed: DayBucket;
  skipped: number;
  /** Abbuchungen der App je Anbieter (geplant und offen) */
  byProvider: Partial<Record<BillingProvider, number>>;
}

const bucket = (): DayBucket => ({ count: 0, sum: 0 });

/** Abbuchungen je Berliner Tag im Zeitraum: Zyklen (Ist) und Vorausschau (Soll) */
export async function billingCalendar(tx: Tx, from: Date, to: Date): Promise<CalendarDay[]> {
  const cycles = await tx
    .select({ cycle: billingCycles, provider: contracts.billingProvider })
    .from(billingCycles)
    .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
    .where(and(gte(billingCycles.dueAt, from), lte(billingCycles.dueAt, to)));
  const days = new Map<string, CalendarDay>();
  const at = (date: Date) => {
    const key = berlinDay(date);
    let d = days.get(key);
    if (!d) {
      d = {
        day: key,
        planned: bucket(),
        legacy: bucket(),
        open: bucket(),
        paid: bucket(),
        failed: bucket(),
        skipped: 0,
        byProvider: {},
      };
      days.set(key, d);
    }
    return d;
  };
  const add = (b: DayBucket, amount: number) => {
    b.count++;
    b.sum += amount;
  };
  for (const { cycle, provider } of cycles) {
    const d = at(cycle.dueAt);
    if (cycle.status === "paid") add(d.paid, cycle.amount);
    else if (cycle.status === "failed") add(d.failed, cycle.amount);
    else if (cycle.status === "skipped") d.skipped++;
    else {
      add(d.open, cycle.amount);
      d.byProvider[provider] = (d.byProvider[provider] ?? 0) + 1;
    }
  }
  for (const p of await projectAll(tx, to)) {
    if (p.date < from) continue;
    const d = at(p.date);
    if (!p.byApp) {
      add(d.legacy, p.amount);
      continue;
    }
    add(d.planned, p.amount);
    d.byProvider[p.provider] = (d.byProvider[p.provider] ?? 0) + 1;
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export interface ForecastMonth {
  month: string;
  /** Abbuchungen der App (inkl. schon angelegter Zyklen) */
  app: DayBucket;
  /** Noch bei der Altplattform (vor dem Stichtag) */
  legacy: DayBucket;
}

/** Prognose je Kalendermonat ab dem laufenden: was die App abbucht und was noch die Altplattform */
export async function forecastMonths(
  tx: Tx,
  months: number,
  now = new Date(),
): Promise<ForecastMonth[]> {
  const first = monthKey(now);
  const keys = Array.from({ length: months }, (_, i) => addMonths(first, i));
  const end = atBerlinDay(`${addMonths(first, months)}-01`, new Date("2000-01-01T00:00:00+01:00"))!;
  const rows = new Map(keys.map((k) => [k, { month: k, app: bucket(), legacy: bucket() }]));
  const add = (b: DayBucket, amount: number) => {
    b.count++;
    b.sum += amount;
  };
  const openCycles = await tx
    .select({ dueAt: billingCycles.dueAt, amount: billingCycles.amount })
    .from(billingCycles)
    .where(
      and(inArray(billingCycles.status, ["scheduled", "charging"]), lt(billingCycles.dueAt, end)),
    );
  for (const c of openCycles) {
    const row = rows.get(monthKey(c.dueAt)) ?? (c.dueAt < now ? rows.get(first) : undefined);
    if (row) add(row.app, c.amount);
  }
  for (const p of await projectAll(tx, new Date(end.getTime() - 1))) {
    const row = rows.get(monthKey(p.date));
    if (row) add(p.byApp ? row.app : row.legacy, p.amount);
  }
  return [...rows.values()];
}

/* ---- Auswertung ---- */

export interface AdminMetrics {
  /** Laufend: aktiv, pausiert oder gekündigt bis zum Ende */
  running: number;
  paused: number;
  /** Monatlicher wiederkehrender Umsatz, Cent, ohne Versand */
  mrr: number;
  forecast30: number;
  forecast90: number;
  months: MonthRow[];
  cohorts: CohortRow[];
  reasons: { reason: string; count: number }[];
  /** Rückhalteangebote der letzten 12 Monate: angenommen je Art, Kündigungen trotz Angebot */
  offers: { accepted: Record<string, number>; declined: number };
}

/** Grund aus dem Portal („Zu teuer: Freitext“) auf den Grund aus der Liste kürzen */
export function reasonLabel(reason: string | null, known: CancelReason[]): string | null {
  if (!reason) return null;
  const match = known.find((r) => reason === r.label || reason.startsWith(`${r.label}: `));
  return match ? match.label : reason;
}

export async function adminMetrics(
  tx: Tx,
  shopId: string,
  now = new Date(),
): Promise<AdminMetrics> {
  const rows = await tx.select().from(contracts);
  const settings = await getShopSettings(tx, shopId);
  const running = rows.filter(
    (c) => c.status === "active" || c.status === "paused" || c.status === "cancelled",
  );
  const lines = running.length
    ? await tx
        .select()
        .from(contractLines)
        .where(
          inArray(
            contractLines.contractId,
            running.map((c) => c.id),
          ),
        )
    : [];
  const byContract = byContractId(lines);
  const mrr = running.reduce((s, c) => s + monthlyValue(c, byContract.get(c.id) ?? []), 0);

  const in90 = await projectAll(tx, new Date(now.getTime() + 90 * DAY_MS));
  const until30 = now.getTime() + 30 * DAY_MS;
  const sum = (list: ProjectedEntry[]) => list.reduce((s, p) => s + p.amount, 0);

  const since = new Date(now.getTime() - 365 * DAY_MS);
  const offerRows = await tx
    .select({ offer: sql<string | null>`${contractEvents.details}->'offer'->>'type'` })
    .from(contractEvents)
    .where(
      and(eq(contractEvents.type, "retention_accepted"), gte(contractEvents.createdAt, since)),
    );
  const accepted: Record<string, number> = {};
  for (const r of offerRows) accepted[r.offer ?? "?"] = (accepted[r.offer ?? "?"] ?? 0) + 1;
  const [declined] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(contractEvents)
    .where(
      and(
        eq(contractEvents.type, "cancelled"),
        gte(contractEvents.createdAt, since),
        sql`(${contractEvents.details}->>'offerDeclined')::boolean is true`,
      ),
    );

  const metrics = rows.map((c) => ({
    ...c,
    cancelReason: reasonLabel(c.cancelReason, settings.cancelReasons),
  }));
  return {
    running: running.length,
    paused: running.filter((c) => c.status === "paused").length,
    mrr: Math.round(mrr),
    forecast30: sum(in90.filter((p) => p.byApp && p.date.getTime() <= until30)),
    forecast90: sum(in90.filter((p) => p.byApp)),
    months: monthlySeries(metrics, 12, now),
    cohorts: cohorts(metrics, 12, now),
    reasons: reasonCounts(metrics, addMonths(monthKey(now), -11)),
    offers: { accepted, declined: declined?.n ?? 0 },
  };
}

/* ---- Mails ---- */

export const MAIL_STATUSES = ["pending", "sent", "skipped", "failed"] as const;

/** Mail-Ausgang, neueste zuerst */
export async function listOutbox(
  tx: Tx,
  filter: { status?: (typeof MAIL_STATUSES)[number]; template?: string } = {},
  limit = 200,
) {
  return tx
    .select({ mail: mails, number: contracts.number })
    .from(mails)
    .leftJoin(contracts, eq(contracts.id, mails.contractId))
    .where(
      and(
        filter.status ? eq(mails.status, filter.status) : undefined,
        filter.template ? eq(mails.template, filter.template) : undefined,
      ),
    )
    .orderBy(desc(mails.createdAt))
    .limit(limit);
}

export async function outboxCounts(tx: Tx): Promise<Record<string, number>> {
  const rows = await tx
    .select({ status: mails.status, n: sql<number>`count(*)::int` })
    .from(mails)
    .groupBy(mails.status);
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

export type MailTemplateRow = typeof mailTemplates.$inferSelect;

export async function listMailTemplateTexts(tx: Tx): Promise<MailTemplateRow[]> {
  return tx.select().from(mailTemplates);
}

/** Eigene Texte einer Vorlage speichern; alles leer = wieder Standard */
export async function saveMailTemplateText(
  tx: Tx,
  shopId: string,
  key: string,
  text: { subject: string; heading: string; intro: string; outro: string },
  now = new Date(),
): Promise<void> {
  if (!text.subject && !text.heading && !text.intro && !text.outro) {
    await tx
      .delete(mailTemplates)
      .where(and(eq(mailTemplates.shopId, shopId), eq(mailTemplates.key, key)));
    return;
  }
  await tx
    .insert(mailTemplates)
    .values({ shopId, key, ...text, updatedAt: now })
    .onConflictDoUpdate({
      target: [mailTemplates.shopId, mailTemplates.key],
      set: { ...text, updatedAt: now },
    });
}
