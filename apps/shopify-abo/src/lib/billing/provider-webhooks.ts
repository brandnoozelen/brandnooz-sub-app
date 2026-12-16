import {
  PROVIDER_EVENT_JOB,
  enqueueJob,
  getProviderAccount,
  markWebhookProcessed,
  recordWebhook,
  withShop,
  type ExternalProvider,
  type Keyring,
  type Database,
} from "@bnz-abo/db";
import { z } from "zod";
import { providerClient, type Fetch } from "./providers";
import { providerFromSlug } from "./providers/credentials";

/*
 * Webhooks der Zahlungsanbieter (Weg B), je Shop eine Adresse /api/zahlung/<anbieter>/<shopId>.
 * Wie bei Shopify (CLAUDE.md Regel 4): Signatur prüfen, je Ereignis einmal vermerken
 * (webhook_events, Kennung „<anbieter>:<id>“), Arbeit als Job einreihen, schnell antworten.
 * Die Shop-ID in der Adresse setzt nur den Kontext: Ohne gültige Signatur mit dem Zugang dieses
 * Shops wird nichts angenommen.
 */

export type ProviderWebhookOutcome =
  | { status: "invalid" }
  | { status: "accepted"; provider: ExternalProvider; events: number; fresh: number };

const shopIdSchema = z.uuid();

export async function acceptProviderWebhook(
  deps: { db: Database; keyring: Keyring; fetch?: Fetch },
  input: { slug: string; shopId: string; headers: Headers; rawBody: string },
): Promise<ProviderWebhookOutcome> {
  const kind = providerFromSlug(input.slug);
  if (!kind || !shopIdSchema.safeParse(input.shopId).success) return { status: "invalid" };
  const shopId = input.shopId;

  const account = await withShop(deps.db, shopId, (tx) =>
    getProviderAccount(tx, shopId, kind, deps.keyring),
  );
  if (!account) return { status: "invalid" };
  // Prüfung außerhalb der Transaktion – PayPal fragt dafür bei PayPal nach
  const events = await providerClient(account, deps.fetch).parseWebhook(
    input.headers,
    input.rawBody,
  );
  if (!events) return { status: "invalid" };

  const fresh = await withShop(deps.db, shopId, async (tx) => {
    let n = 0;
    for (const event of events) {
      const webhookId = `${kind}:${event.id}`;
      const isNew = await recordWebhook(tx, {
        id: webhookId,
        shopId,
        topic: `${kind}/${event.type}`,
      });
      if (!isNew) continue;
      if (event.kind === "ignore") {
        // nichts zu tun – gleich als verarbeitet vermerken
        await markWebhookProcessed(tx, webhookId);
        continue;
      }
      await enqueueJob(tx, {
        shopId,
        type: PROVIDER_EVENT_JOB,
        payload: { provider: kind, webhookId, event: { ...event } },
      });
      n++;
    }
    return n;
  });
  return { status: "accepted", provider: kind, events: events.length, fresh };
}
