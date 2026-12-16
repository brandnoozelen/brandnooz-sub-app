import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Ein Shop, der die App installiert hat (z. B. brandnooz-de.myshopify.com). Das Offline-Token aus
 * dem Token Exchange liegt verschlüsselt (secret-box, Kontext „shops.access_token:<domain>“).
 * RLS: Ein Shop sieht nur sich selbst. Nachschlagen über die Domain (vor dem Kontext) geht nur über
 * die SECURITY-DEFINER-Funktionen shop_lookup / shop_save_token (Migrationen 0001, 0022).
 */
export const shops = pgTable("shops", {
  id: uuid().primaryKey().defaultRandom(),
  domain: text().notNull().unique(),
  accessTokenEncrypted: text(),
  /**
   * Abo-App (Go-live 16.12.2026): Shopify nimmt nur noch ablaufende Offline-Tokens an. Refresh-Token
   * verschlüsselt (Kontext „shops.refresh_token:<domain>“), dazu die Ablaufzeiten. null = altes,
   * unbefristetes Token – wird beim nächsten Öffnen im Admin per Token Exchange ersetzt.
   */
  refreshTokenEncrypted: text(),
  accessTokenExpiresAt: timestamp({ withTimezone: true }),
  refreshTokenExpiresAt: timestamp({ withTimezone: true }),
  scopes: text().notNull().default(""),
  installedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  uninstalledAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
