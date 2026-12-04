/*
 * Quelle: wawisys packages/db/src/secret-box.ts (Stand 03.12.2026).
 * Abo-App: nur das aktuelle Format v1:<keyId>:…, ohne Altformate und Better-Auth-Teil;
 * Kontext frei wählbar (z. B. „shops.access_token:<domain>“).
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/*
 * Geheimnisse, die die App später im Klartext braucht (Shopify-Offline-Token, Adyen-/GoCardless-
 * Zugänge), liegen verschlüsselt in der Datenbank: AES-256-GCM mit einem Datenschlüssel, den
 * HKDF-SHA256 aus einem Schlüssel von ENCRYPTION_KEYS ableitet. Ein Datenbank-Abzug allein verrät
 * sie nicht.
 *
 * Format: v1:<keyId>:<base64url(nonce || daten || tag)>
 * - keyId: Kennung aus ENCRYPTION_KEYS ("k1:<base64 32 Byte>,k0:…", der erste verschlüsselt, alle
 *   entschlüsseln) – Rotation ohne Schemaänderung.
 * - Associated Data = Kontext (Spalte + Shop): Ein Wert lässt sich nicht in eine andere Spalte oder
 *   zu einem anderen Shop kopieren.
 */

const VERSION = "v1";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HKDF_SALT = "bnz-abo:secret-box";
const KEY_ID = /^[a-z0-9]{1,8}$/;

/** Schlüssel nach Kennung; `active` verschlüsselt, alle anderen nur noch zum Entschlüsseln */
export interface Keyring {
  active: string;
  keys: ReadonlyMap<string, Buffer>;
}

/** `k1:<base64 32 Byte>[,k0:…]` – erster Eintrag ist aktiv */
export function parseKeyring(spec: string): Keyring {
  const keys = new Map<string, Buffer>();
  let active: string | undefined;
  for (const entry of spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const at = entry.indexOf(":");
    const id = entry.slice(0, at);
    const key = Buffer.from(entry.slice(at + 1), "base64");
    if (at < 1 || !KEY_ID.test(id)) throw new Error("ENCRYPTION_KEYS: ungültige Kennung");
    if (key.length !== 32) throw new Error(`ENCRYPTION_KEYS: Schlüssel ${id} braucht 32 Byte`);
    if (keys.has(id)) throw new Error(`ENCRYPTION_KEYS: Kennung ${id} doppelt`);
    keys.set(id, key);
    active ??= id;
  }
  if (!active) throw new Error("ENCRYPTION_KEYS: kein Schlüssel");
  return { active, keys };
}

/** Nur lokal und in Tests: ein Schlüssel, per HKDF aus einem anderen Geheimnis abgeleitet */
export function derivedKeyring(secret: string): Keyring {
  const key = Buffer.from(hkdfSync("sha256", secret, HKDF_SALT, "dev-master:v1", 32));
  return { active: "dev", keys: new Map([["dev", key]]) };
}

/** ENCRYPTION_KEYS ist in Produktion Pflicht, sonst aus `devSecret` abgeleitet. */
export function keyringFromEnv(e: Record<string, string | undefined>, devSecret = "dev"): Keyring {
  const spec = e.ENCRYPTION_KEYS?.trim();
  const production = e.NODE_ENV === "production" && e.NEXT_PHASE !== "phase-production-build";
  if (!spec && production) throw new Error("ENCRYPTION_KEYS fehlt");
  return spec ? parseKeyring(spec) : derivedKeyring(devSecret);
}

function fieldKey(master: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", master, HKDF_SALT, "fields:v1", 32));
}

/** Liegt der Wert mit dem aktiven Schlüssel vor? */
export function isCurrent(sealed: string, keyring: Keyring): boolean {
  return sealed.startsWith(`${VERSION}:${keyring.active}:`);
}

export function seal(plain: string, keyring: Keyring, context: string): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", fieldKey(keyring.keys.get(keyring.active)!), nonce, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(context, "utf8"));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const payload = Buffer.concat([nonce, data, cipher.getAuthTag()]).toString("base64url");
  return `${VERSION}:${keyring.active}:${payload}`;
}

/** Entschlüsselt; wirft bei unbekanntem Schlüssel, falschem Kontext oder Manipulation */
export function open(sealed: string, keyring: Keyring, context: string): string {
  const [version, id, payload, ...rest] = sealed.split(":");
  if (version !== VERSION || !id || !payload || rest.length > 0)
    throw new Error("Unbekanntes Format");
  const master = keyring.keys.get(id);
  if (!master) throw new Error("Unbekannter Schlüssel");
  const raw = Buffer.from(payload, "base64url");
  if (raw.length < NONCE_BYTES + TAG_BYTES) throw new Error("Unbekanntes Format");
  const decipher = createDecipheriv("aes-256-gcm", fieldKey(master), raw.subarray(0, NONCE_BYTES), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
  return Buffer.concat([
    decipher.update(raw.subarray(NONCE_BYTES, raw.length - TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}
