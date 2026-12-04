import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyWebhookHmac } from "./webhook-hmac";

const secret = "s3cret";
const body = JSON.stringify({ id: 1, note: "Grüße" });
const sign = (b: string) => createHmac("sha256", secret).update(b, "utf8").digest("base64");

describe("verifyWebhookHmac", () => {
  it("akzeptiert die richtige Signatur", () => {
    expect(verifyWebhookHmac(body, sign(body), secret)).toBe(true);
  });
  it("lehnt veränderten Body, fehlenden oder kaputten Header ab", () => {
    expect(verifyWebhookHmac(body + " ", sign(body), secret)).toBe(false);
    expect(verifyWebhookHmac(body, null, secret)).toBe(false);
    expect(verifyWebhookHmac(body, "kurz", secret)).toBe(false);
  });
});
