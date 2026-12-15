import {
  FINDING_KINDS,
  PAYMENT_OK,
  RECONCILE_LOOKBACK_DAYS,
  berlinDay,
  cycleAmount,
  isFinished,
  nextDelivery,
  stepSchedule,
  summarizeFindings,
  type DryRunCharge,
  type Finding,
  type ReconcileContract,
  type ReconcileCycle,
} from "@bnz-abo/core";
import { and, desc, eq, gte, inArray, isNotNull, or } from "drizzle-orm";
import type { Tx } from "../client.js";
import {
  billingCycles,
  contractLines,
  contracts,
  reconcileRuns,
  type ReconcileChecked,
} from "../schema/index.js";
import { getShopSettings } from "./editions.js";
import { enqueueMail } from "./renewals.js";

/*
 * Täglicher Abgleich (A10): Stand der App laden, Lauf speichern, Warnung an Brandnooz
 * (`alertEmail`) und Trockenlauf am 21. vor dem Stichtag. Der Abgleich ändert nie ein Abo.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** So viele Meldungen werden je Lauf gespeichert (die Zählung je Art umfasst alle) */
export const MAX_STORED_FINDINGS = 1000;
/** So viele Meldungen stehen in der Mail */
const MAIL_FINDINGS = 30;

export interface ReconcileSnapshot {
  contracts: ReconcileContract[];
  cycles: ReconcileCycle[];
  /** Tage nach dem Termin, ab denen eine unbezahlte Bestellung gemeldet wird */
  unpaidAfterDays: number;
  paymentOkTag: string;
  alertEmail: string | null;
}

/** Stand der App: alle Abos, offene Zyklen und alle der letzten RECONCILE_LOOKBACK_DAYS Tage */
export async function reconcileSnapshot(
  tx: Tx,
  shopId: string,
  now = new Date(),
): Promise<ReconcileSnapshot> {
  const settings = await getShopSettings(tx, shopId);
  const since = new Date(now.getTime() - RECONCILE_LOOKBACK_DAYS * DAY_MS);
  const contractRows = await tx
    .select({
      id: contracts.id,
      number: contracts.number,
      status: contracts.status,
      billingProvider: contracts.billingProvider,
      billingFrom: contracts.billingFrom,
      nextBillingAt: contracts.nextBillingAt,
      shopifyContractGid: contracts.shopifyContractGid,
    })
    .from(contracts);
  const cycles = await tx
    .select({
      contractId: billingCycles.contractId,
      cycle: billingCycles.cycle,
      status: billingCycles.status,
      dueAt: billingCycles.dueAt,
      amount: billingCycles.amount,
      providerPaymentId: billingCycles.providerPaymentId,
      shopifyOrderGid: billingCycles.shopifyOrderGid,
      paidAt: billingCycles.paidAt,
      orderSyncedAt: billingCycles.orderSyncedAt,
      chargedBackAt: billingCycles.chargedBackAt,
    })
    .from(billingCycles)
    .where(
      or(inArray(billingCycles.status, ["scheduled", "charging"]), gte(billingCycles.dueAt, since)),
    );
  return {
    contracts: contractRows,
    cycles,
    // Nach dem letzten Wiederholungsversuch noch drei Tage Luft
    unpaidAfterDays: Math.max(0, ...settings.retryDays) + 3,
    paymentOkTag: PAYMENT_OK,
    alertEmail: settings.alertEmail,
  };
}

export interface SaveRunInput {
  kind: "daily" | "manual";
  checked: ReconcileChecked | null;
  findings: Finding[];
  /** Lauf abgebrochen (z. B. Shopify nicht erreichbar) */
  error?: string | null;
  alertEmail: string | null;
  now?: Date;
}

/**
 * Lauf speichern; beim täglichen Lauf mit Meldungen bzw. Abbruch eine Mail an `alertEmail`
 * (einmal je Tag). Gibt die Lauf-ID zurück.
 */
export async function saveReconcileRun(
  tx: Tx,
  shopId: string,
  input: SaveRunInput,
): Promise<{ runId: string; mailed: boolean }> {
  const now = input.now ?? new Date();
  const summary = summarizeFindings(input.findings);
  const errors = input.findings.filter((f) => f.level === "fehler").length;
  const sendMail =
    input.kind === "daily" && !!input.alertEmail && (input.findings.length > 0 || !!input.error);
  const [row] = await tx
    .insert(reconcileRuns)
    .values({
      shopId,
      kind: input.kind,
      status: input.error ? "failed" : "done",
      checked: input.checked,
      summary,
      findings: input.findings.slice(0, MAX_STORED_FINDINGS),
      total: input.findings.length,
      errors,
      error: input.error ?? null,
      mailedTo: sendMail ? input.alertEmail : null,
      createdAt: now,
      finishedAt: now,
    })
    .returning({ id: reconcileRuns.id });
  let mailed = false;
  if (sendMail) {
    const day = berlinDay(now);
    mailed = await enqueueMail(tx, shopId, {
      contractId: null,
      template: "reconcile_alert",
      key: `reconcile:${day}`,
      recipient: input.alertEmail!,
      data: {
        day,
        runId: row!.id,
        total: input.findings.length,
        errors,
        error: input.error ?? null,
        summary: Object.entries(summary).map(([code, count]) => ({
          label: FINDING_KINDS[code as keyof typeof FINDING_KINDS].label,
          count,
        })),
        findings: input.findings.slice(0, MAIL_FINDINGS).map((f) => ({
          abo: f.number,
          lieferung: f.cycle,
          art: FINDING_KINDS[f.code].label,
          text: f.message,
        })),
      },
    });
  }
  return { runId: row!.id, mailed };
}

export type ReconcileRun = typeof reconcileRuns.$inferSelect;

export async function listReconcileRuns(tx: Tx, limit = 20) {
  return tx
    .select({
      id: reconcileRuns.id,
      kind: reconcileRuns.kind,
      status: reconcileRuns.status,
      total: reconcileRuns.total,
      errors: reconcileRuns.errors,
      summary: reconcileRuns.summary,
      error: reconcileRuns.error,
      mailedTo: reconcileRuns.mailedTo,
      createdAt: reconcileRuns.createdAt,
    })
    .from(reconcileRuns)
    .orderBy(desc(reconcileRuns.createdAt))
    .limit(limit);
}

export async function getReconcileRun(tx: Tx, id: string): Promise<ReconcileRun | null> {
  const [row] = await tx.select().from(reconcileRuns).where(eq(reconcileRuns.id, id));
  return row ?? null;
}

/**
 * Trockenlauf (Konzept §8 Schritt 6): Welche umgezogenen Abos würde die App am Tag `day` mit
 * welchem Betrag abbuchen, solange dort noch die Altplattform abrechnet? Nur rechnen, nichts
 * schreiben, nichts abbuchen. Abos mit Stichtag ab `day` rechnet die App schon selbst – sie fehlen
 * hier, genauso wie in der Liste der Altplattform.
 */
export async function dryRunCharges(tx: Tx, day: string): Promise<DryRunCharge[]> {
  const rows = await tx
    .select()
    .from(contracts)
    .where(
      and(
        isNotNull(contracts.importRef),
        isNotNull(contracts.nextBillingAt),
        inArray(contracts.status, ["active", "cancelled"]),
      ),
    );
  const legacy = rows.filter((c) => c.billingFrom === null || c.billingFrom > day);
  if (legacy.length === 0) return [];
  const lines = await tx
    .select()
    .from(contractLines)
    .where(
      inArray(
        contractLines.contractId,
        legacy.map((c) => c.id),
      ),
    );
  const charges: DryRunCharge[] = [];
  for (const c of legacy) {
    // Termine vor dem Tag hat die Altplattform schon abgerechnet: im Takt weiterzählen
    let next = c.nextBillingAt!;
    let deliveries = c.deliveries;
    for (let i = 0; i < 24 && berlinDay(next) < day; i++) {
      next = stepSchedule(c.terms, next);
      deliveries++;
    }
    if (berlinDay(next) !== day) continue;
    const state = { ...c, deliveries };
    if (isFinished(state)) continue;
    charges.push({
      legacyId: (c.importRef ?? "").replace(/^rails:/, ""),
      amount: cycleAmount(
        lines.filter((l) => l.contractId === c.id),
        c.terms,
        nextDelivery(state),
        next,
        c.retentionDiscount,
      ),
    });
  }
  return charges;
}
