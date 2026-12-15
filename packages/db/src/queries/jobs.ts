import { eq, sql } from "drizzle-orm";
import type { Database, Executor } from "../client.js";
import { jobs } from "../schema/index.js";

export interface ClaimedJob {
  id: string;
  shopId: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
}

/** Job einreihen (im Shop-Kontext). */
export async function enqueueJob(
  tx: Executor,
  input: { shopId: string; type: string; payload?: Record<string, unknown>; runAfter?: Date },
): Promise<string> {
  const [row] = await tx
    .insert(jobs)
    .values({ ...input, payload: input.payload ?? {} })
    .returning({ id: jobs.id });
  return row!.id;
}

/** Nächsten fälligen Job holen – über Shop-Grenzen, daher SECURITY DEFINER (claim_job). */
export async function claimJob(db: Database, types: string[]): Promise<ClaimedJob | null> {
  const rows = await db.execute<{
    id: string;
    shop_id: string;
    type: string;
    payload: Record<string, unknown>;
    attempts: number;
  }>(sql`select * from claim_job(${sql.param(types)}::text[])`);
  const r = rows[0];
  return r
    ? { id: r.id, shopId: r.shop_id, type: r.type, payload: r.payload, attempts: r.attempts }
    : null;
}

/**
 * Fertig (im Shop-Kontext). `clearPayload`: Eingangsdaten löschen, z. B. Webhook-Bodys mit
 * Kundendaten, die nach der Verarbeitung nicht mehr gebraucht werden (Datensparsamkeit).
 */
export async function completeJob(
  tx: Executor,
  id: string,
  result: Record<string, unknown> = {},
  options: { clearPayload?: boolean } = {},
): Promise<void> {
  await tx
    .update(jobs)
    .set({
      status: "done",
      result,
      finishedAt: new Date(),
      lockedAt: null,
      ...(options.clearPayload ? { payload: {} } : {}),
    })
    .where(eq(jobs.id, id));
}

/**
 * Fehlgeschlagen (im Shop-Kontext): bis zu `maxAttempts` erneut mit wachsendem Abstand
 * (1, 4, 9 … Minuten), danach endgültig „failed“.
 */
export async function failJob(
  tx: Executor,
  job: Pick<ClaimedJob, "id" | "attempts">,
  error: string,
  maxAttempts = 5,
): Promise<"retry" | "failed"> {
  if (job.attempts >= maxAttempts) {
    await tx
      .update(jobs)
      .set({ status: "failed", error, finishedAt: new Date(), lockedAt: null })
      .where(eq(jobs.id, job.id));
    return "failed";
  }
  const delayMinutes = job.attempts * job.attempts;
  await tx
    .update(jobs)
    .set({
      status: "queued",
      error,
      lockedAt: null,
      runAfter: sql`now() + make_interval(mins => ${delayMinutes})`,
    })
    .where(eq(jobs.id, job.id));
  return "retry";
}

/**
 * Wiederkehrenden Job für alle installierten Shops einreihen (SECURITY DEFINER enqueue_shop_jobs,
 * Migration 0007). Höchstens einer je Shop wartet; der nächste frühestens nach `everyMinutes`.
 */
export async function enqueueShopJobs(
  db: Database,
  type: string,
  everyMinutes: number,
): Promise<number> {
  const rows = await db.execute<{ n: number }>(
    sql`select enqueue_shop_jobs(${type}, make_interval(mins => ${everyMinutes})) as n`,
  );
  return rows[0]?.n ?? 0;
}
