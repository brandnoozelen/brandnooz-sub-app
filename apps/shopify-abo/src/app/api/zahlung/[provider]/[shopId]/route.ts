import { acceptProviderWebhook } from "@/lib/billing/provider-webhooks";
import { db, keyring } from "@/lib/db";

/**
 * Webhooks von Adyen, GoCardless und PayPal (Weg B). Adresse je Shop, steht auf der
 * Einstellungsseite „Zahlungsanbieter“.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ provider: string; shopId: string }> },
): Promise<Response> {
  const { provider, shopId } = await params;
  const rawBody = await request.text();
  const outcome = await acceptProviderWebhook(
    { db: db(), keyring: keyring() },
    { slug: provider, shopId, headers: request.headers, rawBody },
  );
  if (outcome.status === "invalid")
    // GoCardless wiederholt 498 („Token Invalid“) nicht – eine falsche Signatur wird nicht besser
    return new Response("Unauthorized", { status: provider === "gocardless" ? 498 : 401 });
  // Adyen erwartet „[accepted]“ als Antwort
  return outcome.provider === "adyen"
    ? new Response("[accepted]", { status: 200, headers: { "content-type": "text/plain" } })
    : new Response(null, { status: 204 });
}
