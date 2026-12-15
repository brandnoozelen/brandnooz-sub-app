import type { Finding, FindingCode } from "@bnz-abo/core/reconcile";
import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, shopId } from "./columns.js";

/*
 * Täglicher Abgleich (A10): ein Lauf je Tag (bzw. von Hand) mit den gefundenen Abweichungen.
 * Gespeichert werden Abo-Nummern und Zahlungs-IDs, keine Kundendaten.
 */

/** Was der Lauf geprüft hat; null = Quelle nicht abgefragt (z. B. Adyen ohne Abfrage-API) */
export interface ReconcileChecked {
  contracts: number;
  cycles: number;
  shopify: number | null;
  orders: number | null;
  payments: Record<string, number | null>;
  /** Hinweise zu Quellen, die nicht abgefragt werden konnten */
  notes: string[];
}

export const reconcileRuns = pgTable(
  "reconcile_runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    /** daily = vom Worker, manual = Knopf in der App */
    kind: text().notNull(),
    /** done | failed */
    status: text().notNull(),
    checked: jsonb().$type<ReconcileChecked>(),
    summary: jsonb().$type<Partial<Record<FindingCode, number>>>().notNull().default({}),
    /** Höchstens MAX_STORED_FINDINGS, Fehler zuerst */
    findings: jsonb().$type<Finding[]>().notNull().default([]),
    total: integer().notNull().default(0),
    errors: integer().notNull().default(0),
    error: text(),
    mailedTo: text(),
    createdAt: createdAt(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.shopId, t.createdAt)],
);
