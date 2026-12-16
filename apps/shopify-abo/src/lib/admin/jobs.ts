import {
  ADMIN_BULK_LIMIT,
  CONTRACT_STATUS_JOB,
  PortalError,
  applyBulk,
  enqueueJob,
  finishRefund,
  getRefundForJob,
  type AdminChange,
  type ClaimedJob,
  type Tx,
} from "@bnz-abo/db";
import { z } from "zod";
import { PLANNER_JOB } from "../billing/jobs";
import { ProviderError, type Provider } from "../billing/providers/types";
import { PORTAL_SYNC_JOB } from "../portal/shopify-sync";

/*
 * Jobs aus dem Admin (A7): Massenaktionen (je Abo ein Savepoint, ein Fehler stoppt die anderen
 * nicht) und Erstattungen bei Weg B. Was Shopify betrifft, folgt als eigener Job (Status, Termin).
 */

export const ADMIN_BULK_JOB = "admin_bulk";
export const REFUND_JOB = "admin_refund";
export const CURRENCY = "EUR";

/** Nach einer Aktion: Status und Termin im Shopify-Vertrag nachziehen, Planer anstoßen */
export async function afterAdminChange(tx: Tx, shopId: string, change: AdminChange) {
  if (change.shopifyStatus && change.shopifyContractGid)
    await enqueueJob(tx, {
      shopId,
      type: CONTRACT_STATUS_JOB,
      payload: { contractId: change.contractId, action: change.shopifyStatus },
    });
  if (change.nextBillingAt && change.shopifyContractGid)
    await enqueueJob(tx, {
      shopId,
      type: PORTAL_SYNC_JOB,
      payload: { contractId: change.contractId, action: "next_billing" },
    });
  if (change.planNow) await enqueueJob(tx, { shopId, type: PLANNER_JOB, payload: {} });
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Bitte ein Datum wählen.");

export const bulkActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pause") }),
  z.object({ action: z.literal("resume"), day }),
  z.object({
    action: z.literal("shift"),
    days: z.coerce
      .number({ error: "Bitte eine Zahl angeben." })
      .int("Bitte ganze Tage angeben.")
      .min(-60, "Höchstens 60 Tage früher.")
      .max(120, "Höchstens 120 Tage später.")
      .refine((n) => n !== 0, "0 Tage ändert nichts."),
  }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().max(500) }),
]);

export const bulkPayload = z.object({
  ids: z.array(z.uuid()).min(1).max(ADMIN_BULK_LIMIT),
  bulk: bulkActionSchema,
  staffId: z.string().nullable(),
});
export type BulkPayload = z.infer<typeof bulkPayload>;

export interface BulkResult {
  done: number;
  skipped: { id: string; reason: string }[];
}

/** Massenaktion: jedes Abo für sich, Fehler einzelner Abos werden gesammelt */
export async function runBulk(
  tx: Tx,
  shopId: string,
  payload: BulkPayload,
  now = new Date(),
): Promise<BulkResult> {
  const result: BulkResult = { done: 0, skipped: [] };
  for (const id of payload.ids) {
    try {
      await tx.transaction(async (sp) => {
        const change = await applyBulk(sp, shopId, id, payload.bulk, payload, now);
        await afterAdminChange(sp, shopId, change);
      });
      result.done++;
    } catch (error) {
      if (!(error instanceof PortalError)) throw error;
      result.skipped.push({ id, reason: error.message });
    }
  }
  return result;
}

export const refundPayload = z.object({ refundId: z.uuid() });

/** Abgelehnt ist endgültig (4xx); Netzwerk, 5xx, 429 → Job wiederholen (gleicher Schlüssel) */
const finalError = (e: ProviderError) =>
  e.status !== null && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;

/**
 * Erstattung beim Anbieter. Die Kennung der Erstattung ist der Idempotenz-Schlüssel: Ein
 * wiederholter Job erstattet nicht doppelt. Nach dem letzten Versuch gilt sie als gescheitert.
 */
export async function runRefund(
  tx: Tx,
  job: Pick<ClaimedJob, "attempts" | "payload">,
  providerFor: (kind: "adyen" | "gocardless" | "paypal_direct") => Promise<Provider>,
  maxAttempts = 5,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const { refundId } = refundPayload.parse(job.payload);
  const row = await getRefundForJob(tx, refundId);
  if (!row) return { note: "Erstattung gelöscht" };
  if (row.refund.status !== "pending") return { note: `Schon ${row.refund.status}` };
  const kind = row.contract.billingProvider;
  if (kind === "shopify" || !row.paymentId) {
    await finishRefund(tx, row.refund, { error: "Keine Zahlung beim Anbieter" }, now);
    return { failed: "Keine Zahlung beim Anbieter" };
  }
  try {
    const provider = await providerFor(kind);
    const { refundId: providerRefundId } = await provider.refund({
      paymentId: row.paymentId,
      amount: row.refund.amount,
      currency: CURRENCY,
      key: `refund:${row.refund.id}`,
    });
    await finishRefund(tx, row.refund, { refundId: providerRefundId }, now);
    return { refunded: row.refund.amount, providerRefundId };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (!finalError(error) && job.attempts < maxAttempts) throw error;
    await finishRefund(tx, row.refund, { error: error.message }, now);
    return { failed: error.message };
  }
}
