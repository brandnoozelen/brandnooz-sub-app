/*
 * Quelle: wawisys packages/db/src/migrate.ts (Stand 03.12.2026), ohne Umschlüsseln.
 */
import { sql } from "drizzle-orm";
import { createDb } from "./client.js";
import { runMigrations } from "./migrations.js";

/** Wendet offene Migrationen an – als Besitzer-Rolle (MIGRATION_DATABASE_URL). */
const url =
  process.env.MIGRATION_DATABASE_URL ?? "postgres://abo_owner:abo_owner@localhost:5432/abo";

const db = createDb(url, { max: 1 });

/** Im Container-Stack startet die App oft vor der Datenbank. */
async function waitForDatabase(timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await db.execute(sql`select 1`);
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      console.log("Warte auf die Datenbank …");
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}

try {
  await waitForDatabase();
  await runMigrations(db);
  console.log("Migrationen angewendet");
} catch (error) {
  console.error("Migration fehlgeschlagen:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
