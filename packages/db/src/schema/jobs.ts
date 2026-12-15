/*
 * Quelle: wawisys packages/db/src/schema/jobs.ts (Stand 03.12.2026).
 * Abo-App: shop_id statt tenant_id, ohne created_by (keine eigenen Benutzer), ohne webhook_endpoints.
 */
import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, shopId } from "./columns.js";

/**
 * Hintergrund-Jobs – eine kleine Warteschlange in Postgres statt Redis. Der Worker holt Jobs über
 * claim_job() (Migration 0001, SKIP LOCKED) und arbeitet sie im Shop-Kontext ab.
 *
 * queued = bereit; running = in Arbeit; done/failed = fertig
 */
export const jobStatusEnum = pgEnum("job_status", ["queued", "running", "done", "failed"]);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    type: text().notNull(),
    status: jobStatusEnum().notNull().default("queued"),
    payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb().$type<Record<string, unknown>>(),
    error: text(),
    attempts: integer().notNull().default(0),
    /** Frühester Start (Wiederholungen mit Abstand) */
    runAfter: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.status, t.runAfter),
    index().on(t.shopId, t.createdAt),
    // Abo-App (A10, Lasttest): Planer sucht offene Jobs je Abo und Zyklus („läuft schon?“) –
    // ohne Index wächst das bei 8.000 wartenden Abbuchungen quadratisch
    index("jobs_open_by_contract")
      .on(t.type, sql`(${t.payload}->>'contractId')`)
      .where(sql`${t.status} in ('queued', 'running')`),
  ],
);
