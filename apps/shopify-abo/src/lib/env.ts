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
  /** Parallele Job-Schleifen im Worker (A10: 8.000 Abbuchungen am 21.) */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
  /** Mail-Versand (Entscheidung 55): ohne SMTP_HOST bleiben Mails im Ausgang „pending“ */
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  MAIL_FROM: z.string().min(1).default("brandnooz <info@brandnooz.de>"),
  MAIL_REPLY_TO: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Erst beim ersten Gebrauch prüfen – beim Bauen des Images sind die Werte noch nicht gesetzt. */
export function env(): Env {
  // Leere Werte (z. B. `SMTP_HOST=` aus compose) gelten als nicht gesetzt
  cached ??= schema.parse(
    Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== "")),
  );
  return cached;
}
