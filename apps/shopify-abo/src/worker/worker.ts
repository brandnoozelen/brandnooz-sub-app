/*
 * Quelle: wawisys apps/admin/src/lib/jobs/worker.ts (Stand 03.12.2026), stark gekürzt.
 * Abo-App: läuft im eigenen Container (RUN_WORKER=1), Handler im Shop-Kontext, Wiederholung mit
 * Abstand über failJob statt sofort „failed“.
 */
import {
  claimJob,
  completeJob,
  enqueueShopJobs,
  failJob,
  MAIL_SEND_JOB,
  withShop,
  type ClaimedJob,
} from "@bnz-abo/db";
import { PLANNER_EVERY_MINUTES, PLANNER_JOB } from "@/lib/billing/jobs";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { checkSmtp, smtpConfigured } from "@/lib/mail/smtp";
import {
  RECONCILE_EVERY_MINUTES,
  RECONCILE_HOUR,
  RECONCILE_JOB,
  berlinHour,
} from "@/lib/reconcile/jobs";
import { HANDLERS } from "./handlers";

const IDLE_MS = 2_000;
/** So oft prüft der Worker, ob ein Shop einen neuen Planer-Lauf braucht */
const SCHEDULE_MS = 5 * 60_000;
let lastSchedule = 0;
/** Neue Mails stoßen ihren Versand selbst an; dieser Durchlauf holt nur Liegengebliebenes */
const MAIL_SWEEP_MINUTES = 10;

/** Planer je Shop einreihen – die Datenbank sorgt dafür, dass höchstens einer wartet. */
async function schedule(): Promise<void> {
  if (Date.now() - lastSchedule < SCHEDULE_MS) return;
  lastSchedule = Date.now();
  try {
    const n = await enqueueShopJobs(db(), PLANNER_JOB, PLANNER_EVERY_MINUTES);
    if (n > 0) console.log(`[worker] Planer für ${n} Shop(s) eingereiht`);
    // Ausgang: Wiederholungen nach SMTP-Fehlern und Mails von vor der Einrichtung (Entscheidung 55)
    if (smtpConfigured()) await enqueueShopJobs(db(), MAIL_SEND_JOB, MAIL_SWEEP_MINUTES);
    // Abgleich einmal am Morgen (A10); vor RECONCILE_HOUR nicht, danach höchstens alle 20 h
    if (berlinHour(new Date()) >= RECONCILE_HOUR) {
      const r = await enqueueShopJobs(db(), RECONCILE_JOB, RECONCILE_EVERY_MINUTES);
      if (r > 0) console.log(`[worker] Abgleich für ${r} Shop(s) eingereiht`);
    }
  } catch (error) {
    console.error("[worker] Planer einreihen:", error instanceof Error ? error.message : error);
  }
}

async function handle(job: ClaimedJob): Promise<void> {
  const handler = HANDLERS[job.type];
  try {
    if (!handler) throw new Error(`Unbekannter Job-Typ ${job.type}`);
    await withShop(db(), job.shopId, async (tx) => {
      const { result, clearPayload } = await handler(job, tx);
      await completeJob(tx, job.id, result, { clearPayload });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const outcome = await withShop(db(), job.shopId, (tx) => failJob(tx, job, message)).catch(
      () => "unbekannt",
    );
    console.error(`[worker] ${job.type} ${job.id} fehlgeschlagen (${outcome}):`, message);
  }
}

async function loop(): Promise<never> {
  // Abo-App (A10): mehrere Schleifen holen über SKIP LOCKED je einen anderen Job
  for (;;) {
    await schedule();
    let job: ClaimedJob | null = null;
    try {
      job = await claimJob(db(), Object.keys(HANDLERS));
    } catch (error) {
      console.error(
        "[worker] Abholen fehlgeschlagen:",
        error instanceof Error ? error.message : error,
      );
    }
    if (job) await handle(job);
    else await new Promise((resolve) => setTimeout(resolve, IDLE_MS));
  }
}

const state = globalThis as unknown as { aboWorker?: boolean };

/** Einmal pro Prozess starten (auch bei Hot-Reload im Dev-Server), WORKER_CONCURRENCY Schleifen. */
export function startWorker(): void {
  if (state.aboWorker) return;
  state.aboWorker = true;
  const n = env().WORKER_CONCURRENCY;
  console.log(`[worker] gestartet (${n} parallel)`);
  void checkSmtp();
  for (let i = 0; i < n; i++) void loop();
}
