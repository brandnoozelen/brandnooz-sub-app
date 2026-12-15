import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * App-Proxy (Kundenportal unter /apps/abo): Shopify hängt shop, logged_in_customer_id,
 * path_prefix, timestamp und signature an. Signatur = Hex(HMAC-SHA256(Client Secret, Nachricht));
 * Nachricht = alle Parameter außer signature als „k=v“ (mehrfache Werte mit Komma verbunden),
 * sortiert und ohne Trenner aneinandergehängt.
 */

/** Höchstens so alt darf eine signierte Anfrage sein (Wiederholung abgefangener Adressen) */
export const PROXY_MAX_AGE_SECONDS = 10 * 60;

const SHOP = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export interface ProxyContext {
  shop: string;
  /** Eingeloggter Kunde im Shop (Shopify-Konto), sonst null */
  customerId: string | null;
  /** Pfad, unter dem der Kunde die Seite sieht, z. B. /apps/abo */
  pathPrefix: string;
}

export function proxyMessage(params: URLSearchParams): string {
  const grouped = new Map<string, string[]>();
  for (const [key, value] of params) {
    if (key === "signature") continue;
    grouped.set(key, [...(grouped.get(key) ?? []), value]);
  }
  return [...grouped]
    .map(([key, values]) => `${key}=${values.join(",")}`)
    .sort()
    .join("");
}

export function signProxyParams(params: URLSearchParams, secret: string): string {
  return createHmac("sha256", secret).update(proxyMessage(params), "utf8").digest("hex");
}

/** Prüft Signatur, Alter und Shop; null = nicht von Shopify */
export function verifyProxyRequest(
  params: URLSearchParams,
  secret: string,
  now = new Date(),
): ProxyContext | null {
  const given = params.get("signature") ?? "";
  if (!/^[0-9a-f]{64}$/.test(given)) return null;
  const expected = Buffer.from(signProxyParams(params, secret), "hex");
  if (!timingSafeEqual(Buffer.from(given, "hex"), expected)) return null;
  const timestamp = Number(params.get("timestamp"));
  if (!Number.isFinite(timestamp)) return null;
  if (Math.abs(now.getTime() / 1000 - timestamp) > PROXY_MAX_AGE_SECONDS) return null;
  const shop = params.get("shop") ?? "";
  if (!SHOP.test(shop)) return null;
  const customerId = params.get("logged_in_customer_id") ?? "";
  const pathPrefix = params.get("path_prefix") ?? "/apps/abo";
  return {
    shop,
    customerId: /^\d+$/.test(customerId) ? customerId : null,
    pathPrefix: /^\/[a-z0-9/_-]+$/i.test(pathPrefix) ? pathPrefix.replace(/\/$/, "") : "/apps/abo",
  };
}
