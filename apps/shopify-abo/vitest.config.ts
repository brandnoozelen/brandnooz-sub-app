import { defineConfig } from "vitest/config";

// DB-Tests brauchen eine laufende Postgres (scripts/db-local-setup.sh) und laufen nur mit VITEST_DB=1.
const withDb = process.env.VITEST_DB === "1";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: withDb ? [] : ["src/**/*.db.test.ts"],
    fileParallelism: false,
  },
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
});
