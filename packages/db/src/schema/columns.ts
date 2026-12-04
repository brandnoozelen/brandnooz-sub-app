/*
 * Quelle: wawisys packages/db/src/schema/columns.ts (Stand 03.12.2026); shopId neu.
 */
import { timestamp, uuid } from "drizzle-orm/pg-core";
import { shops } from "./shops.js";

export const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
export const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Fremdschlüssel auf den Shop. Jede Tabelle damit braucht eine RLS-Policy (rls.db.test.ts). */
export const shopId = () =>
  uuid()
    .notNull()
    .references(() => shops.id, { onDelete: "cascade" });
