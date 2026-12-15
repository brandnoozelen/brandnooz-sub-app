import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, shopId } from "./columns.js";

/*
 * Cool-Pakete (A8): Wer ein Paket mit 2, 3 oder 4 Boxen kauft, bekommt je Box einen Gutschein –
 * ein Rabattcode in Shopify, an den Käufer gebunden, einmal einlösbar, 3 Jahre gültig. Neu in der
 * Abo-App (kein Vorbild in wawisys).
 */

/** Varianten, die ein Cool-Paket sind, und wie viele Gutscheine je Stück */
export const coolPackages = pgTable(
  "cool_packages",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    variantGid: text().notNull(),
    /** Anzeige, Momentaufnahme */
    title: text().notNull().default(""),
    vouchers: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex().on(t.shopId, t.variantGid),
    check("cool_packages_vouchers", sql`${t.vouchers} between 1 and 12`),
  ],
);

/**
 * Ein Gutschein je Box. (shop, order, position) eindeutig: Ein zweiter Lauf zur selben Bestellung
 * (orders/create und orders/paid) legt keine weiteren an. Der Code steht schon vor dem Anlegen in
 * Shopify fest – bricht der Job danach ab, findet der nächste Lauf den Rabatt über den Code.
 *
 * pending = noch nicht in Shopify; created = Rabattcode angelegt; failed = Fehler (wird wiederholt)
 */
export const coolVouchers = pgTable(
  "cool_vouchers",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    orderGid: text().notNull(),
    /** Bestellnummer zur Anzeige, z. B. #1042 */
    orderName: text().notNull().default(""),
    position: integer().notNull(),
    customerGid: text().notNull(),
    email: text().notNull(),
    code: text().notNull(),
    /** Cent; null = Wert stand beim Kauf noch nicht fest, gilt der Wert beim Anlegen */
    amount: integer(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    status: text().notNull().default("pending"),
    discountGid: text(),
    error: text(),
    createdAt: createdAt(),
    createdInShopifyAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex().on(t.shopId, t.orderGid, t.position),
    uniqueIndex().on(t.shopId, t.code),
    index().on(t.shopId, t.status),
    index().on(t.shopId, t.email),
    check(
      "cool_vouchers_values",
      sql`${t.position} >= 1 and ${t.status} in ('pending', 'created', 'failed')
        and (${t.amount} is null or ${t.amount} > 0)`,
    ),
  ],
);
