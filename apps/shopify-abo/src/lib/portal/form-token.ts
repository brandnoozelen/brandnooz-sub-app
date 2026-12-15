import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * Schutz der Portal-Formulare vor fremden Seiten (CSRF): Cookies kommen durch den App-Proxy
 * nicht an, ein eingeloggter Shopify-Kunde aber schon (logged_in_customer_id). Jedes Formular
 * trägt daher ein Token = HMAC(Secret, Shop | Kennung | Stundenfenster); gültig im laufenden und
 * im vorigen Fenster. Dasselbe Verfahren signiert Hinweise, die per Weiterleitung mitreisen.
 */

const HOUR_MS = 60 * 60 * 1000;

const mac = (secret: string, parts: string[]) =>
  createHmac("sha256", secret).update(parts.join("|"), "utf8").digest("base64url");

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function formToken(secret: string, shop: string, identity: string, now = new Date()) {
  return mac(secret, ["form", shop, identity, String(Math.floor(now.getTime() / HOUR_MS))]);
}

export function checkFormToken(
  secret: string,
  shop: string,
  identity: string,
  token: string,
  now = new Date(),
): boolean {
  const bucket = Math.floor(now.getTime() / HOUR_MS);
  return [bucket, bucket - 1].some((b) =>
    same(token, mac(secret, ["form", shop, identity, String(b)])),
  );
}

/** Hinweis für die nächste Seite (nach Weiterleitung), gegen Fälschung signiert */
export const signNotice = (secret: string, shop: string, text: string) =>
  mac(secret, ["notice", shop, text]);

export const checkNotice = (secret: string, shop: string, text: string, sig: string) =>
  same(sig, signNotice(secret, shop, text));
