import type { ExternalProvider } from "@bnz-abo/db";
import { z } from "zod";
import { CREDENTIALS, FIELDS } from "./credentials";

/*
 * Formular „Zahlungsanbieter“: Geheimnisse werden nie wieder angezeigt. Ein leeres Feld behält den
 * gespeicherten Wert, damit man z. B. nur den HMAC-Schlüssel tauschen kann.
 */

export type ProviderFormResult =
  | { ok: true; data: { sandbox: boolean; credentials: Record<string, string> } }
  | { ok: false; fieldErrors: Record<string, string> };

export function parseProviderForm(
  provider: ExternalProvider,
  get: (name: string) => string,
  existing: Record<string, string> | null,
): ProviderFormResult {
  const input: Record<string, string> = {};
  for (const f of FIELDS[provider]) {
    const value = get(f.name).trim();
    input[f.name] = value === "" && f.secret ? (existing?.[f.name] ?? "") : value;
  }
  const sandbox = get("sandbox") === "1";
  const parsed = CREDENTIALS[provider].safeParse(input);
  const fieldErrors: Record<string, string> = {};
  if (!parsed.success)
    for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0])] ??= issue.message;
  if (provider === "adyen" && !sandbox && !input.livePrefix)
    fieldErrors.livePrefix = "Für Live ist das Präfix der Live-URL nötig.";
  if (Object.keys(fieldErrors).length > 0 || !parsed.success) return { ok: false, fieldErrors };
  return { ok: true, data: { sandbox, credentials: parsed.data as Record<string, string> } };
}

const leadSchema = z.coerce
  .number({ message: "Bitte eine Zahl angeben." })
  .int("Bitte eine ganze Zahl angeben.")
  .min(2, "2 bis 14 Tage.")
  .max(14, "2 bis 14 Tage.");

export function parseSepaLeadDays(
  value: string,
): { ok: true; data: number } | { ok: false; fieldErrors: Record<string, string> } {
  const parsed = leadSchema.safeParse(value.trim() || "x");
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, fieldErrors: { sepaLeadDays: parsed.error.issues[0]!.message } };
}
