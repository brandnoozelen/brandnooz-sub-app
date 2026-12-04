import { createHmac, timingSafeEqual } from "node:crypto";

/** X-Shopify-Hmac-Sha256 = Base64(HMAC-SHA256(Client Secret, roher Body)) */
export function verifyWebhookHmac(
  rawBody: string,
  hmacHeader: string | null,
  secret: string,
): boolean {
  if (!hmacHeader) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  const given = Buffer.from(hmacHeader, "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
