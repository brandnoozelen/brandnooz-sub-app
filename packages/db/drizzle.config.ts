import { defineConfig } from "drizzle-kit";

// Migrationen laufen als Besitzer-Rolle, nie als App-Rolle (scripts/db-local-setup.sh).
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.MIGRATION_DATABASE_URL ?? "postgres://abo_owner:abo_owner@localhost:5432/abo",
  },
  casing: "snake_case",
  strict: true,
});
