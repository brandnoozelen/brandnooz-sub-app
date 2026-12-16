import {
  findShopByDomain,
  saveShopToken,
  withShopTokenLock,
  type Executor,
  type ShopRecord,
} from "@bnz-abo/db";
import { db, keyring } from "../db";
import { env } from "../env";
import { adminClient, type AdminClient } from "./admin-api";
import { verifySessionToken } from "./session-token";
import { exchangeForOfflineToken, refreshOfflineToken, type OfflineToken } from "./token-exchange";

/** So lange vor dem Ablauf wird das Access-Token schon erneuert */
const REFRESH_MARGIN_MS = 5 * 60_000;

/** Ist das gespeicherte Token ein ablaufendes und noch eine Weile gültig? */
export function tokenUsable(record: ShopRecord, now = new Date()): boolean {
  return (
    !!record.accessToken &&
    !!record.refreshToken &&
    !!record.accessTokenExpiresAt &&
    record.accessTokenExpiresAt.getTime() - now.getTime() > REFRESH_MARGIN_MS
  );
}

const plus = (seconds: number | null, now: Date) =>
  seconds === null ? null : new Date(now.getTime() + seconds * 1000);

async function store(tx: Executor, shop: string, token: OfflineToken): Promise<void> {
  const now = new Date();
  await saveShopToken(
    tx,
    {
      domain: shop,
      accessToken: token.accessToken,
      scopes: token.scope,
      refreshToken: token.refreshToken,
      accessTokenExpiresAt: plus(token.expiresIn, now),
      refreshTokenExpiresAt: plus(token.refreshTokenExpiresIn, now),
    },
    keyring(),
  );
}

/**
 * Gültiges Access-Token des Shops: gespeichertes nehmen, kurz vor Ablauf erneuern (unter Sperre,
 * Refresh-Tokens gelten nur einmal), sonst – mit Session-Token – per Token Exchange neu holen.
 * Alte, unbefristete Tokens (ohne Refresh-Token) nimmt Shopify nicht mehr an: werden ersetzt.
 */
export async function shopAccessToken(
  shop: string,
  sessionToken: string | null,
): Promise<{ record: ShopRecord; accessToken: string }> {
  const e = env();
  const cached = await findShopByDomain(db(), shop, keyring());
  if (cached && tokenUsable(cached)) return { record: cached, accessToken: cached.accessToken! };

  return withShopTokenLock(db(), shop, async (tx) => {
    // Unter der Sperre neu lesen: Ein anderer Prozess kann gerade erneuert haben
    let record = await findShopByDomain(tx, shop, keyring());
    if (record && tokenUsable(record)) return { record, accessToken: record.accessToken! };

    const refreshValid =
      record?.refreshToken &&
      (!record.refreshTokenExpiresAt || record.refreshTokenExpiresAt.getTime() > Date.now());
    let token: OfflineToken | null = null;
    if (refreshValid) {
      try {
        token = await refreshOfflineToken({
          shop,
          refreshToken: record!.refreshToken!,
          apiKey: e.SHOPIFY_API_KEY,
          apiSecret: e.SHOPIFY_API_SECRET,
        });
      } catch (error) {
        if (!sessionToken) throw error;
        console.warn(`[auth] ${shop}: Erneuern fehlgeschlagen, neuer Token Exchange`);
      }
    }
    if (!token && sessionToken)
      token = await exchangeForOfflineToken({
        shop,
        sessionToken,
        apiKey: e.SHOPIFY_API_KEY,
        apiSecret: e.SHOPIFY_API_SECRET,
      });
    if (!token)
      throw new Error(`Kein gültiger Zugang für ${shop} – die App einmal im Shopify-Admin öffnen.`);
    if (token.expiresIn === null)
      console.warn(`[auth] ${shop}: Shopify hat ein unbefristetes Token geliefert`);
    await store(tx, shop, token);
    record = await findShopByDomain(tx, shop, keyring());
    if (!record?.accessToken) throw new Error(`Kein Zugang für ${shop}`);
    return { record, accessToken: record.accessToken };
  });
}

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

  const { record, accessToken } = await shopAccessToken(shop, sessionToken);
  return {
    shop,
    shopId: record.id,
    staffId: claims.sub ?? null,
    admin: adminClient({
      shop,
      accessToken,
      apiVersion: e.SHOPIFY_API_VERSION,
    }),
  };
}

/** Admin-Client für den Worker (ohne Session-Token, nur gespeichertes Offline-Token) */
export async function offlineAdmin(shop: string): Promise<AdminClient> {
  const { accessToken } = await shopAccessToken(shop, null);
  return adminClient({
    shop,
    accessToken,
    apiVersion: env().SHOPIFY_API_VERSION,
  });
}
