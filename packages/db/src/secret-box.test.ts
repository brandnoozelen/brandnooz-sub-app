import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  derivedKeyring,
  isCurrent,
  keyringFromEnv,
  open,
  parseKeyring,
  seal,
} from "./secret-box.js";

const k = (id: string) => `${id}:${randomBytes(32).toString("base64")}`;

describe("secret-box", () => {
  it("verschlüsselt und entschlüsselt mit Kontext", () => {
    const ring = parseKeyring(k("k1"));
    const sealed = seal("shpat_geheim", ring, "shops.access_token:a.myshopify.com");
    expect(sealed).toMatch(/^v1:k1:/);
    expect(sealed).not.toContain("geheim");
    expect(open(sealed, ring, "shops.access_token:a.myshopify.com")).toBe("shpat_geheim");
  });

  it("lehnt falschen Kontext (anderer Shop) ab", () => {
    const ring = derivedKeyring("test");
    const sealed = seal("x", ring, "shops.access_token:a.myshopify.com");
    expect(() => open(sealed, ring, "shops.access_token:b.myshopify.com")).toThrow();
  });

  it("entschlüsselt nach Rotation mit altem Schlüssel, verschlüsselt mit neuem", () => {
    const old = k("k1");
    const sealed = seal("x", parseKeyring(old), "c");
    const rotated = parseKeyring(`${k("k2")},${old}`);
    expect(open(sealed, rotated, "c")).toBe("x");
    expect(isCurrent(sealed, rotated)).toBe(false);
    expect(isCurrent(seal("x", rotated, "c"), rotated)).toBe(true);
  });

  it("prüft ENCRYPTION_KEYS", () => {
    expect(() => parseKeyring("k1:kurz")).toThrow(/32 Byte/);
    expect(() => keyringFromEnv({ NODE_ENV: "production" })).toThrow(/fehlt/);
    expect(keyringFromEnv({}).active).toBe("dev");
  });
});
