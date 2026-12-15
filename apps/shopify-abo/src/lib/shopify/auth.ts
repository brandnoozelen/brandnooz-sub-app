import { findShopByDomain, saveShopToken } from "@bnz-abo/db";
import { db, keyring } from "../db";
import { env } from "../env";
import { adminClient, type AdminClient } from "./admin-api";
import { verifySessionToken } from "./session-token";
import { exchangeForOfflineToken } from "./token-exchange";

export interface AdminContext {
  shop: string;
  shopId: string;
  admin: AdminClient;
  /** Shopify-Mitarbeiter aus dem Session-Token („sub“), für den Verlauf; null ohne Angabe */
  staffId: string | null;
}

/**
 * Anfrage aus dem eingebetteten Admin authentifizieren: Session-Token prüfen, Offline-Token aus der
 * Datenbank nehmen – fehlt es (erste Öffnung, nach Deinstallation), per Token Exchange holen.
 */
export async function authenticateAdmin(sessionToken: string): Promise<AdminContext> {
  const e = env();
  const { shop, claims } = verifySessionToken(sessionToken, {
    apiKey: e.SHOPIFY_API_KEY,
    apiSecret: e.SHOPIFY_API_SECRET,
  });

  let record = await findShopByDomain(db(), shop, keyring());
  if (!record?.accessToken) {
    const token = await exchangeForOfflineToken({
      shop,
      sessionToken,
      apiKey: e.SHOPIFY_API_KEY,
      apiSecret: e.SHOPIFY_API_SECRET,
    });
    if (token.expiresIn !== null) {
      console.warn(
        `[auth] ${shop}: Offline-Token läuft ab (${token.expiresIn}s) – Refresh fehlt noch (A0)`,
      );
    }
    await saveShopToken(
      db(),
      { domain: shop, accessToken: token.accessToken, scopes: token.scope },
      keyring(),
    );
    record = await findShopByDomain(db(), shop, keyring());
  }
  if (!record?.accessToken) throw new Error(`Kein Zugang für ${shop}`);

  return {
    shop,
    shopId: record.id,
    staffId: claims.sub ?? null,
    admin: adminClient({
      shop,
      accessToken: record.accessToken,
      apiVersion: e.SHOPIFY_API_VERSION,
    }),
  };
}

/** Admin-Client für den Worker (ohne Session-Token, nur gespeichertes Offline-Token) */
export async function offlineAdmin(shop: string): Promise<AdminClient> {
  const record = await findShopByDomain(db(), shop, keyring());
  if (!record?.accessToken) throw new Error(`Kein Offline-Token für ${shop}`);
  return adminClient({
    shop,
    accessToken: record.accessToken,
    apiVersion: env().SHOPIFY_API_VERSION,
  });
}
