/*
 * Quelle: wawisys packages/db/src/migrations.ts (Stand 03.12.2026).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { Database } from "./client.js";

/** Offene Migrationen anwenden (als Besitzer-Rolle). Ordner relativ zu dist/ bzw. src/. */
export async function runMigrations(db: Database): Promise<void> {
  const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), "../drizzle");
  await migrate(db, { migrationsFolder });
}
