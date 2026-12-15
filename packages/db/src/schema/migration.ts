import type { MigrationReport } from "@bnz-abo/core/migration";
import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, shopId, updatedAt } from "./columns.js";
import { contracts, plans } from "./subscriptions.js";

/*
 * Umzug der Bestandsabos aus der Altplattform (A9): Zuordnung Box → Variante und Angebot → Plan,
 * Importläufe (je Datei, mit Kohorte) und je umgezogenem Abo der Stand in Shopify.
 * Vorbild: wawisys subscription-import (Probelauf, 5.000er-Dateien); Tabellen neu.
 */

/** Box der Altplattform (Edition, Upgrade, ohne Alkohol) → Shopify-Variante */
export const migrationEditions = pgTable(
  "migration_editions",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    /** editionKey() aus abo-core, z. B. „12:3:ohne-alkohol“ */
    legacyKey: text().notNull(),
    variantGid: text().notNull(),
    title: text().notNull().default(""),
    sku: text().notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.shopId, t.legacyKey)],
);

/** Angebot der Altplattform (offers.id) → Plan der App */
export const migrationOffers = pgTable(
  "migration_offers",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    offerId: text().notNull(),
    planId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex().on(t.shopId, t.offerId),
    foreignKey({
      columns: [t.planId, t.shopId],
      foreignColumns: [plans.id, plans.shopId],
      name: "migration_offers_plan_same_shop",
    }).onDelete("cascade"),
  ],
);

/** Ein Import (eine Datei) in eine Kohorte. Der Bericht enthält Zeilen und Abo-IDs, keine Kundendaten. */
export const migrationBatches = pgTable(
  "migration_batches",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    cohort: text().notNull(),
    fileName: text().notNull().default(""),
    /** PayPal über Shopify (Weg A) oder direkt (Weg B) */
    paypalRoute: text().notNull().default("shopify"),
    report: jsonb().$type<MigrationReport>().notNull(),
    /** imported → (undoing → undone) */
    status: text().notNull().default("imported"),
    staffId: text(),
    createdAt: createdAt(),
    undoneAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.shopId, t.cohort),
    check("migration_batches_status", sql`${t.status} in ('imported', 'undoing', 'undone')`),
    check("migration_batches_paypal", sql`${t.paypalRoute} in ('shopify', 'paypal_direct')`),
  ],
);

/**
 * Je umgezogenem Abo: Stand in Shopify (Kunde, Zahlungsart, Vertrag) und Prüfung der Referenz beim
 * Anbieter. Adresse und Namen liegen nur bis zum Anlegen in Shopify verschlüsselt hier
 * (secret-box, Kontext „migration_contracts:<contractId>“), danach wird `payload_encrypted` geleert.
 */
export const migrationContracts = pgTable(
  "migration_contracts",
  {
    contractId: uuid().primaryKey(),
    shopId: shopId(),
    batchId: uuid()
      .notNull()
      .references(() => migrationBatches.id, { onDelete: "cascade" }),
    legacyId: text().notNull(),
    /** pending → created | failed */
    shopifyState: text().notNull().default("pending"),
    shopifyError: text(),
    /** Zahlungsart in Shopify (PayPal-Vereinbarung, Weg A) */
    paymentMethodGid: text(),
    payloadEncrypted: text(),
    /** unchecked → ok | failed; not_needed bei Weg A */
    refCheck: text().notNull().default("unchecked"),
    refError: text(),
    /** Stichtag der Abrechnung durch die App (Kopie, für den Bericht) */
    billingFrom: date(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.contractId, t.shopId],
      foreignColumns: [contracts.id, contracts.shopId],
      name: "migration_contracts_contract_same_shop",
    }).onDelete("cascade"),
    index().on(t.shopId, t.batchId),
    index().on(t.shopId, t.shopifyState),
    check(
      "migration_contracts_states",
      sql`${t.shopifyState} in ('pending', 'created', 'failed')
        and ${t.refCheck} in ('unchecked', 'ok', 'failed', 'not_needed')`,
    ),
  ],
);
