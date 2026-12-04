import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Ein Shop, der die App installiert hat (z. B. brandnooz-de.myshopify.com). Das Offline-Token aus
 * dem Token Exchange liegt verschlüsselt (secret-box, Kontext „shops.access_token:<domain>“).
 * RLS: Ein Shop sieht nur sich selbst. Nachschlagen über die Domain (vor dem Kontext) geht nur über
 * die SECURITY-DEFINER-Funktionen shop_lookup / shop_install (Migration 0001).
 */
export const shops = pgTable("shops", {
  id: uuid().primaryKey().defaultRandom(),
  domain: text().notNull().unique(),
  accessTokenEncrypted: text(),
  scopes: text().notNull().default(""),
  installedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  uninstalledAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
