import { eq, sql } from "drizzle-orm";
import type { Database, Executor } from "../client.js";
import { shops } from "../schema/index.js";
import { open, seal, type Keyring } from "../secret-box.js";

/** Kontext für das verschlüsselte Offline-Token (an die Domain gebunden) */
export const tokenContext = (domain: string) => `shops.access_token:${domain}`;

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
}

/**
 * Shop über die Domain nachschlagen – vor dem Shop-Kontext (Webhook, Token Exchange). Läuft über
 * die SECURITY-DEFINER-Funktion shop_lookup, weil RLS ohne Kontext nichts zeigt.
 */
export async function findShopByDomain(
  db: Database,
  domain: string,
  keyring: Keyring,
): Promise<ShopRecord | null> {
  const rows = await db.execute<{
    id: string;
    access_token_encrypted: string | null;
    scopes: string;
    uninstalled_at: string | null;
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
  db: Database,
  input: { domain: string; accessToken: string; scopes: string },
  keyring: Keyring,
): Promise<string> {
  if (!isShopDomain(input.domain)) throw new Error("Ungültige Shop-Domain");
  const sealed = seal(input.accessToken, keyring, tokenContext(input.domain));
  const rows = await db.execute<{ shop_install: string }>(
    sql`select shop_install(${input.domain}, ${sealed}, ${input.scopes})`,
  );
  return rows[0]!.shop_install;
}

/** app/uninstalled: Token löschen, Shop als deinstalliert markieren (im Shop-Kontext). */
export async function markUninstalled(tx: Executor, shopId: string): Promise<void> {
  await tx
    .update(shops)
    .set({ accessTokenEncrypted: null, uninstalledAt: new Date() })
    .where(eq(shops.id, shopId));
}
