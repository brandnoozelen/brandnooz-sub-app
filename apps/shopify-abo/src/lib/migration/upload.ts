import {
  berlinDay,
  migrateRows,
  readLegacyFile,
  type MigrationItem,
  type MigrationReport,
} from "@bnz-abo/core";
import { migrationMappings, type Tx } from "@bnz-abo/db";
import { z } from "zod";

/* Umzug (A9): Datei aus dem Formular lesen und prüfen – gemeinsam für Probelauf und Import. */

export const MAX_FILE_BYTES = 8 * 1024 * 1024;

export const uploadSchema = z.object({
  cohort: z
    .string()
    .trim()
    .min(1, "Bitte eine Kohorte angeben, z. B. „1 – Intern“.")
    .max(60, "Höchstens 60 Zeichen."),
  paypalRoute: z.enum(["shopify", "paypal_direct"], { error: "Bitte PayPal-Weg wählen." }),
});

/** Datei aus FormData als Text; deutsche Meldung bei Problemen */
export async function fileText(
  formData: FormData,
  name = "file",
): Promise<{ ok: true; text: string; fileName: string } | { ok: false; message: string }> {
  const file = formData.get(name);
  if (!(file instanceof File) || file.size === 0)
    return { ok: false, message: "Bitte eine CSV-Datei auswählen." };
  if (file.size > MAX_FILE_BYTES) return { ok: false, message: "Die Datei ist größer als 8 MB." };
  return { ok: true, text: await file.text(), fileName: file.name.slice(0, 200) };
}

/** Bericht für die Anzeige kürzen: höchstens so viele Einträge je Liste */
export function shortReport(report: MigrationReport, max = 200): MigrationReport {
  return {
    ...report,
    problems: report.problems.slice(0, max),
    skips: report.skips.slice(0, max),
    warnings: report.warnings.slice(0, max),
  };
}

export type CheckResult =
  { ok: true; items: MigrationItem[]; report: MigrationReport } | { ok: false; message: string };

/** Datei prüfen (Probelauf): nichts wird geschrieben */
export async function checkFile(
  tx: Tx,
  text: string,
  paypalRoute: "shopify" | "paypal_direct",
  now = new Date(),
): Promise<CheckResult> {
  const read = readLegacyFile(text);
  if (!read.ok) return read;
  const maps = await migrationMappings(tx);
  if (maps.editions.size === 0 || maps.offers.size === 0)
    return { ok: false, message: "Bitte zuerst die Zuordnungen für Boxen und Angebote hochladen." };
  return { ok: true, ...migrateRows(read.rows, { ...maps, today: berlinDay(now), paypalRoute }) };
}
