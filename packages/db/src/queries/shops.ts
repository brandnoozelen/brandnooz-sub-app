import { eq, sql } from "drizzle-orm";
import type { Database, Executor } from "../client.js";
import { shops } from "../schema/index.js";
import { open, seal, type Keyring } from "../secret-box.js";

/** Kontext für das verschlüsselte Offline-Token (an die Domain gebunden) */
export const tokenContext = (domain: string) => `shops.access_token:${domain}`;
/** Kontext für das verschlüsselte Refresh-Token */
export const refreshContext = (domain: string) => `shops.refresh_token:${domain}`;

const DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export function isShopDomain(value: string): boolean {
  return DOMAIN.test(value);
}

export interface ShopRecord {
  id: string;
  domain: string;
  accessToken: string | null;
  scopes: string;
  uninstalledAt: Date | null;
  /** null = altes, unbefristetes Token (Shopify nimmt es nicht mehr an) */
  refreshToken: string | null;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
}

/**
 * Shop über die Domain nachschlagen – vor dem Shop-Kontext (Webhook, Token Exchange). Läuft über
 * die SECURITY-DEFINER-Funktion shop_lookup, weil RLS ohne Kontext nichts zeigt.
 */
export async function findShopByDomain(
  db: Executor,
  domain: string,
  keyring: Keyring,
): Promise<ShopRecord | null> {
  const rows = await db.execute<{
    id: string;
    access_token_encrypted: string | null;
    scopes: string;
    uninstalled_at: string | null;
    refresh_token_encrypted: string | null;
    access_token_expires_at: string | null;
    refresh_token_expires_at: string | null;
  }>(sql`select * from shop_lookup(${domain})`);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    domain,
    accessToken: row.access_token_encrypted
      ? open(row.access_token_encrypted, keyring, tokenContext(domain))
      : null,
    scopes: row.scopes,
    uninstalledAt: row.uninstalled_at ? new Date(row.uninstalled_at) : null,
    refreshToken: row.refresh_token_encrypted
      ? open(row.refresh_token_encrypted, keyring, refreshContext(domain))
      : null,
    accessTokenExpiresAt: row.access_token_expires_at
      ? new Date(row.access_token_expires_at)
      : null,
    refreshTokenExpiresAt: row.refresh_token_expires_at
      ? new Date(row.refresh_token_expires_at)
      : null,
  };
}

/**
 * Nur ID und Status über die Domain, ohne das Token zu entschlüsseln (Webhooks). So scheitern
 * z. B. app/uninstalled oder shop/redact nie an einem nicht lesbaren Token.
 */
export async function findShopIdByDomain(
  db: Database,
  domain: string,
): Promise<{ id: string; uninstalledAt: Date | null } | null> {
  const rows = await db.execute<{ id: string; uninstalled_at: string | null }>(
    sql`select id, uninstalled_at from shop_lookup(${domain})`,
  );
  const row = rows[0];
  return row
    ? { id: row.id, uninstalledAt: row.uninstalled_at ? new Date(row.uninstalled_at) : null }
    : null;
}

/**
 * Installation bzw. neues Offline-Token speichern (Token Exchange). Legt den Shop an oder
 * aktualisiert ihn und hebt eine frühere Deinstallation auf. Gibt die Shop-ID zurück.
 */
export async function saveShopToken(
  db: Executor,
  input: {
    domain: string;
    accessToken: string;
    scopes: string;
    /** Ablaufende Offline-Tokens: Refresh-Token und Ablaufzeiten (fehlen nur in alten Tests) */
    refreshToken?: string | null;
    accessTokenExpiresAt?: Date | null;
    refreshTokenExpiresAt?: Date | null;
  },
  keyring: Keyring,
): Promise<string> {
  if (!isShopDomain(input.domain)) throw new Error("Ungültige Shop-Domain");
  const sealed = seal(input.accessToken, keyring, tokenContext(input.domain));
  const refresh = input.refreshToken
    ? seal(input.refreshToken, keyring, refreshContext(input.domain))
    : null;
  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  const rows = await db.execute<{ shop_save_token: string }>(
    sql`select shop_save_token(${input.domain}, ${sealed}, ${input.scopes}, ${refresh},
      ${iso(input.accessTokenExpiresAt)}::timestamptz, ${iso(input.refreshTokenExpiresAt)}::timestamptz)`,
  );
  return rows[0]!.shop_save_token;
}

/**
 * Erneuern des Tokens nur unter einer Sperre je Shop: Refresh-Tokens gelten einmal, zwei
 * gleichzeitige Erneuerungen (App und Worker) würden sich sonst gegenseitig aussperren.
 */
export async function withShopTokenLock<T>(
  db: Database,
  domain: string,
  fn: (tx: Executor) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`shop_token:${domain}`}))`);
    return fn(tx);
  });
}

/** app/uninstalled: Token löschen, Shop als deinstalliert markieren (im Shop-Kontext). */
export async function markUninstalled(tx: Executor, shopId: string): Promise<void> {
  await tx
    .update(shops)
    .set({
      accessTokenEncrypted: null,
      refreshTokenEncrypted: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
      uninstalledAt: new Date(),
    })
    .where(eq(shops.id, shopId));
}
