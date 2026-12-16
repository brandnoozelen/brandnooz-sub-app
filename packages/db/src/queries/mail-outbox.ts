import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { mails } from "../schema/index.js";

/*
 * Mail-Ausgang (Versand per SMTP, Entscheidung 55): Mails liegen in `mails` (Entscheidung 22). Der
 * Job `mail_send` holt die wartenden eines Shops, die App rendert und verschickt sie. Ein Fehler
 * zählt einen Versuch und wartet mit wachsendem Abstand; nach MAX_MAIL_ATTEMPTS bleibt die Mail
 * „failed“ und steht im Admin.
 */

export const MAIL_SEND_JOB = "mail_send";
export const MAX_MAIL_ATTEMPTS = 5;
/** Abstand nach dem n-ten Fehlversuch: 5, 15, 45, 135 Minuten */
export const mailRetryDelayMs = (attempts: number) => 5 * 60_000 * 3 ** (attempts - 1);

export type OutboxMail = typeof mails.$inferSelect;

/**
 * Versand-Job für den Shop einreihen, wenn keiner wartet (im Shop-Kontext, mit der Mail in
 * derselben Transaktion). Zwei gleichzeitige Transaktionen können zwei Jobs anlegen – harmlos,
 * die Mails selbst werden mit SKIP LOCKED geholt.
 */
export async function ensureMailSendJob(tx: Tx, shopId: string): Promise<void> {
  await tx.execute(sql`
    insert into jobs (shop_id, type)
    select ${shopId}, ${MAIL_SEND_JOB}
    where not exists (
      select 1 from jobs where shop_id = ${shopId} and type = ${MAIL_SEND_JOB} and status = 'queued'
    )`);
}

/** Fällige wartende Mails holen und bis zum Ende der Transaktion sperren (älteste zuerst). */
export async function claimPendingMails(tx: Tx, now: Date, limit: number): Promise<OutboxMail[]> {
  return tx
    .select()
    .from(mails)
    .where(
      and(
        eq(mails.status, "pending"),
        or(isNull(mails.nextAttemptAt), lte(mails.nextAttemptAt, now)),
      ),
    )
    .orderBy(asc(mails.createdAt))
    .limit(limit)
    .for("update", { skipLocked: true });
}

/** Geheimes aus den Daten entfernen, sobald die Mail erledigt ist (Anmeldelink des Portals). */
function scrub(data: Record<string, unknown>): Record<string, unknown> {
  if (!("token" in data)) return data;
  const rest = { ...data };
  delete rest.token;
  return rest;
}

export async function markMailSent(tx: Tx, mail: OutboxMail, now: Date): Promise<void> {
  await tx
    .update(mails)
    .set({ status: "sent", sentAt: now, error: null, nextAttemptAt: null, data: scrub(mail.data) })
    .where(eq(mails.id, mail.id));
}

export async function markMailSkipped(tx: Tx, mail: OutboxMail, reason: string): Promise<void> {
  await tx
    .update(mails)
    .set({ status: "skipped", error: reason, nextAttemptAt: null, data: scrub(mail.data) })
    .where(eq(mails.id, mail.id));
}

/** Fehlversuch: später erneut, nach dem letzten Versuch „failed“. Gibt den neuen Status zurück. */
export async function markMailFailed(
  tx: Tx,
  mail: OutboxMail,
  error: string,
  now: Date,
): Promise<"pending" | "failed"> {
  const attempts = mail.attempts + 1;
  const final = attempts >= MAX_MAIL_ATTEMPTS;
  await tx
    .update(mails)
    .set({
      status: final ? "failed" : "pending",
      attempts,
      error: error.slice(0, 500),
      nextAttemptAt: final ? null : new Date(now.getTime() + mailRetryDelayMs(attempts)),
      data: final ? scrub(mail.data) : mail.data,
    })
    .where(eq(mails.id, mail.id));
  return final ? "failed" : "pending";
}

/** Fehlgeschlagene Mail erneut versuchen (Admin). */
export async function retryMail(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx
    .update(mails)
    .set({ status: "pending", attempts: 0, nextAttemptAt: null, error: null })
    .where(and(eq(mails.id, id), eq(mails.status, "failed")))
    .returning({ id: mails.id, shopId: mails.shopId });
  if (rows[0]) await ensureMailSendJob(tx, rows[0].shopId);
  return rows.length > 0;
}

/** Noch fällige Mails nach einem Lauf (für „weiter machen“) */
export async function countDueMails(tx: Tx, now: Date): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(mails)
    .where(
      and(
        eq(mails.status, "pending"),
        or(isNull(mails.nextAttemptAt), lte(mails.nextAttemptAt, now)),
      ),
    );
  return row?.n ?? 0;
}
