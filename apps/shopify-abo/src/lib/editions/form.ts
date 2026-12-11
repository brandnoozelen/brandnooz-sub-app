import { editionIssues, isHolidayRegion, type Edition, type HolidayRegion } from "@bnz-abo/core";
import { z } from "zod";

/*
 * Formulare der Seite „Ausgaben“: eine Ausgabe und die Einstellungen zum ersten Termin
 * (Welpenschutz). Fachliche Grenzen aus abo-core, Meldungen auf Deutsch.
 */

export type FormResult<T> =
  { ok: true; data: T } | { ok: false; fieldErrors: Record<string, string> };

export function parseEditionForm(get: (name: string) => string): FormResult<Edition> {
  const edition: Edition = {
    month: get("month").trim(),
    title: get("title").trim(),
    saleFrom: get("saleFrom").trim(),
    saleUntil: get("saleUntil").trim(),
    deliveryNote: get("deliveryNote").trim(),
  };
  const fieldErrors: Record<string, string> = {};
  for (const issue of editionIssues(edition)) fieldErrors[issue.field] ??= issue.message;
  return Object.keys(fieldErrors).length > 0
    ? { ok: false, fieldErrors }
    : { ok: true, data: edition };
}

export interface StartSettings {
  puppyProtectionDays: number;
  puppyProtectionMode: "shift" | "next";
  holidayRegion: HolidayRegion;
}

const settingsSchema = z.object({
  puppyProtectionDays: z.coerce
    .number({ message: "Bitte eine Zahl angeben." })
    .int("Bitte eine ganze Zahl angeben.")
    .min(0, "0 bis 30 Werktage.")
    .max(30, "0 bis 30 Werktage."),
  puppyProtectionMode: z.enum(["shift", "next"], { message: "Bitte eine Regel wählen." }),
  holidayRegion: z.string().refine(isHolidayRegion, "Bitte ein Bundesland wählen."),
});

export function parseStartSettings(get: (name: string) => string): FormResult<StartSettings> {
  const parsed = settingsSchema.safeParse({
    puppyProtectionDays: get("puppyProtectionDays").trim() || "0",
    puppyProtectionMode: get("puppyProtectionMode"),
    holidayRegion: get("holidayRegion"),
  });
  if (parsed.success) return { ok: true, data: parsed.data as StartSettings };
  const fieldErrors: Record<string, string> = {};
  for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0])] ??= issue.message;
  return { ok: false, fieldErrors };
}
