import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { bearer, verifySessionToken } from "./session-token";

const apiKey = "key123";
const apiSecret = "secret456";
const now = 1_800_000_000;

function jwt(claims: Record<string, unknown>, secret = apiSecret, alg = "HS256"): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = `${enc({ alg, typ: "JWT" })}.${enc(claims)}`;
  return `${head}.${createHmac("sha256", secret).update(head).digest("base64url")}`;
}

const valid = {
  iss: "https://dev-abo.myshopify.com/admin",
  dest: "https://dev-abo.myshopify.com",
  aud: apiKey,
  sub: "42",
  exp: now + 60,
  nbf: now - 1,
};

describe("verifySessionToken", () => {
  it("liefert den Shop für ein gültiges Token", () => {
    expect(verifySessionToken(jwt(valid), { apiKey, apiSecret, now }).shop).toBe(
      "dev-abo.myshopify.com",
    );
  });

  it.each([
    ["falsches Secret", jwt(valid, "anders")],
    ["abgelaufen", jwt({ ...valid, exp: now - 60 })],
    ["noch nicht gültig", jwt({ ...valid, nbf: now + 60 })],
    ["andere App", jwt({ ...valid, aud: "fremd" })],
    ["iss und dest verschieden", jwt({ ...valid, iss: "https://evil.myshopify.com/admin" })],
    ["kein myshopify", jwt({ ...valid, iss: "https://x.com/admin", dest: "https://x.com" })],
    ["alg none", jwt(valid, apiSecret, "none")],
    ["kein JWT", "abc"],
  ])("lehnt ab: %s", (_name, token) => {
    expect(() => verifySessionToken(token, { apiKey, apiSecret, now })).toThrow();
  });

  it("liest den Bearer-Header", () => {
    expect(bearer("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(bearer(null)).toBeNull();
    expect(bearer("Basic x")).toBeNull();
  });
});
