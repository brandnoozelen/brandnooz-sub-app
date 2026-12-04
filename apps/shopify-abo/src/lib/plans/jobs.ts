import { enqueueJob, type Tx } from "@bnz-abo/db";

export const PLAN_SYNC_JOB = "plan_sync";

/** Nach dem Speichern eines Plans: Übertragung nach Shopify einreihen (im Shop-Kontext). */
export function enqueuePlanSync(tx: Tx, shopId: string, planId: string): Promise<string> {
  return enqueueJob(tx, { shopId, type: PLAN_SYNC_JOB, payload: { planId } });
}
