import { acceptWebhook } from "@/lib/webhooks";

/** Ein Endpunkt für alle Themen (shopify.app.toml: uri = "/api/webhooks"). */
export async function POST(request: Request): Promise<Response> {
  const raw = await request.text();
  const outcome = await acceptWebhook(request.headers, raw);
  if (outcome === "invalid") return new Response("Unauthorized", { status: 401 });
  return new Response(null, { status: 200 });
}
