"use server";

import { compareDryRun, readLegacyCharges } from "@bnz-abo/core";
import { dryRunCharges, enqueueJob, withShop } from "@bnz-abo/db";
import { z } from "zod";
import { authAction, field, type ActionResult } from "@/lib/action-auth";
import { db } from "@/lib/db";
import { fileText } from "@/lib/migration/upload";
import { RECONCILE_MANUAL_JOB } from "@/lib/reconcile/jobs";

/** Abgleich jetzt laufen lassen (Job, Ergebnis nach dem nächsten Neuladen) */
export async function runNowAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  await withShop(db(), ctx.shopId, (tx) =>
    enqueueJob(tx, { shopId: ctx.shopId, type: RECONCILE_MANUAL_JOB, payload: {} }),
  );
  return { ok: true, message: "Abgleich eingereiht – Ergebnis in etwa einer Minute." };
}

const daySchema = z.iso.date("Bitte einen Tag angeben.");

/** Mehr Einträge je Liste zeigt die Seite nicht */
const MAX_LIST = 300;

/**
 * Trockenlauf (Konzept §8 Schritt 6): Was würde die App am Tag abbuchen, verglichen mit der Liste
 * der Altplattform für denselben Tag. Rechnet nur, schreibt und bucht nichts.
 */
export async function dryRunAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const day = daySchema.safeParse(field(formData)("day"));
  if (!day.success)
    return {
      ok: false,
      message: "Bitte die Eingaben prüfen.",
      fieldErrors: { day: day.error.issues[0]!.message },
    };
  const file = await fileText(formData);
  if (!file.ok) return file;
  const legacy = readLegacyCharges(file.text);
  if (!legacy.ok) return { ok: false, message: legacy.error };
  const app = await withShop(db(), ctx.shopId, (tx) => dryRunCharges(tx, day.data));
  const report = compareDryRun(day.data, app, legacy.charges);
  return {
    ok: true,
    message:
      report.onlyApp.length + report.onlyLegacy.length + report.amountDiffs.length === 0
        ? "Trockenlauf: keine Abweichung."
        : "Trockenlauf: Abweichungen gefunden.",
    data: {
      ...report,
      onlyApp: report.onlyApp.slice(0, MAX_LIST),
      onlyLegacy: report.onlyLegacy.slice(0, MAX_LIST),
      amountDiffs: report.amountDiffs.slice(0, MAX_LIST),
    },
  };
}
