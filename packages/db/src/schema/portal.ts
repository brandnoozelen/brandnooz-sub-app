import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, shopId } from "./columns.js";

/*
 * Kundenportal (A6). Quelle: wawisys packages/db/src/schema/subscription-contracts.ts
 * (subscription_portal_tokens/_sessions, Stand 03.12.2026). Abo-App: shop_id statt tenant_id.
 *
 * Anmeldelink per Mail: nur der Hash liegt hier, 30 Minuten gültig, einmal benutzbar. Die Sitzung
 * läuft nicht über ein Cookie (der App Proxy entfernt Cookies), sondern als Kennung in Links und
 * Formularen – ebenfalls nur als Hash gespeichert, kurze Laufzeit.
 */
export const portalTokens = pgTable(
  "portal_tokens",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    email: text().notNull(),
    tokenHash: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.tokenHash), index().on(t.shopId, t.email, t.createdAt)],
);

export const portalSessions = pgTable(
  "portal_sessions",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    email: text().notNull(),
    tokenHash: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.tokenHash), index().on(t.shopId, t.expiresAt)],
);
