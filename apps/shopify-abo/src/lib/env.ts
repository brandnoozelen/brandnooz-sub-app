import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().default("postgres://abo_app:abo_app@localhost:5432/abo"),
  SHOPIFY_API_KEY: z.string().min(1, "SHOPIFY_API_KEY fehlt"),
  SHOPIFY_API_SECRET: z.string().min(1, "SHOPIFY_API_SECRET fehlt"),
  SHOPIFY_API_VERSION: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .default("2026-10"),
  SHOPIFY_APP_URL: z.url().optional(),
  RUN_WORKER: z.enum(["0", "1"]).default("0"),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Erst beim ersten Gebrauch prüfen – beim Bauen des Images sind die Werte noch nicht gesetzt. */
export function env(): Env {
  cached ??= schema.parse(process.env);
  return cached;
}
