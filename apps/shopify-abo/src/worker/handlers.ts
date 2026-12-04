import { eq, shops, type ClaimedJob, type Tx } from "@bnz-abo/db";
import { WEBHOOK_JOB } from "@/lib/webhooks";

export interface HandlerResult {
  result?: Record<string, unknown>;
  /** Eingangsdaten nach Erfolg löschen (Kundendaten aus Webhooks) */
  clearPayload?: boolean;
}

/** Ein Handler läuft im Shop-Kontext (tx) des Jobs. */
export type Handler = (job: ClaimedJob, tx: Tx) => Promise<HandlerResult>;

/**
 * Webhooks nach Thema. A1: Pflicht-Webhooks (DSGVO). Die Abo-Themen (subscription_contracts/*,
 * subscription_billing_attempts/*, orders/*) bekommen ab A4 ihre Handler.
 */
async function handleWebhook(job: ClaimedJob, tx: Tx): Promise<HandlerResult> {
  const topic = String(job.payload.topic ?? "");
  switch (topic) {
    case "shop/redact":
      // 48 h nach der Deinstallation: alle Daten des Shops löschen (Fremdschlüssel mit CASCADE)
      await tx.delete(shops).where(eq(shops.id, job.shopId));
      return { result: { deleted: "shop" } };
    case "customers/data_request":
      // Bis A2 speichert die App keine Kundendaten außer kurzzeitig in Webhook-Jobs.
      // TODO A6: Auskunft aus Verträgen zusammenstellen und an den Händler schicken.
      return { result: { note: "keine gespeicherten Kundendaten" }, clearPayload: true };
    case "customers/redact":
      // TODO A2: Kundendaten in Verträgen anonymisieren, sobald es sie gibt.
      return { result: { note: "keine gespeicherten Kundendaten" }, clearPayload: true };
    default:
      return { result: { note: `noch kein Handler für ${topic}` }, clearPayload: true };
  }
}

export const HANDLERS: Record<string, Handler> = {
  [WEBHOOK_JOB]: handleWebhook,
};
