/*
 * Quelle: wawisys packages/db/src/client.ts (Stand 03.12.2026).
 * Abo-App: withShop / app.shop_id statt withTenant / app.tenant_id.
 */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index.js";

export function createDb(databaseUrl: string, options: { max?: number } = {}) {
  // NOTICE-Meldungen (z. B. "relation already exists, skipping") nicht ins Log schreiben.
  const client = postgres(databaseUrl, { max: options.max ?? 10, onnotice: () => {} });
  return drizzle(client, { schema, casing: "snake_case" });
}

export type Database = ReturnType<typeof createDb>;

/** Laufende Transaktion – darin gilt der Shop-Kontext. */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Datenbank oder laufende Transaktion – Abfragen funktionieren mit beidem. */
export type Executor = Database | Tx;

/**
 * Führt `fn` in einer Transaktion aus, in der `app.shop_id` gesetzt ist. Nur darin sehen und
 * schreiben die RLS-Policies Zeilen dieses Shops; außerhalb liefern fachliche Tabellen nichts.
 * `set_config(…, true)` gilt nur bis zum Ende der Transaktion – über den Verbindungspool kann
 * der Kontext also nicht in eine fremde Anfrage durchsickern.
 */
export async function withShop<T>(
  db: Database,
  shopId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.shop_id', ${shopId}, true)`);
    return fn(tx);
  });
}
