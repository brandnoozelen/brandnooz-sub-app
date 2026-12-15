"use server";

import {
  and,
  enqueueJob,
  eq,
  jobs,
  saveCoolPackages,
  saveCoolSettings,
  sql,
  withShop,
} from "@bnz-abo/db";
import { authAction, field, type ActionResult } from "@/lib/action-auth";
import { db } from "@/lib/db";
import { COOL_VOUCHER_JOB } from "@/lib/orders/order-tags";
import { parseCoolPackages, parseCoolSettings } from "@/lib/orders/settings-form";

const invalid = (fieldErrors: Record<string, string>): ActionResult => ({
  ok: false,
  message: "Bitte die markierten Felder prüfen.",
  fieldErrors,
});

/** Kollektion, Wert, Gültigkeit, Präfix, Kombinierbarkeit (A8) */
export async function saveCoolSettingsAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const parsed = parseCoolSettings(field(formData), (name) => formData.get(name) !== null);
  if (!parsed.ok) return invalid(parsed.fieldErrors);
  await withShop(db(), ctx.shopId, (tx) => saveCoolSettings(tx, ctx.shopId, parsed.data));
  return { ok: true, message: "Cool-Einstellungen gespeichert." };
}

/** Cool-Pakete: Variante → Zahl der Gutscheine (ersetzt die Liste) */
export async function saveCoolPackagesAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const parsed = parseCoolPackages(field(formData)("packages"));
  if (!parsed.ok) return invalid(parsed.fieldErrors);
  await withShop(db(), ctx.shopId, (tx) => saveCoolPackages(tx, ctx.shopId, parsed.data));
  return { ok: true, message: "Cool-Pakete gespeichert." };
}

/** Offene und fehlgeschlagene Gutscheine erneut in Shopify anlegen (ein Job für alle) */
export async function retryVouchersAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  await withShop(db(), ctx.shopId, async (tx) => {
    // Nicht doppelt einreihen, solange ein Lauf für alle noch wartet
    const waiting = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.type, COOL_VOUCHER_JOB),
          eq(jobs.status, "queued"),
          sql`${jobs.payload}->>'orderGid' is null`,
        ),
      )
      .limit(1);
    if (waiting.length === 0)
      await enqueueJob(tx, {
        shopId: ctx.shopId,
        type: COOL_VOUCHER_JOB,
        payload: { orderGid: null },
      });
  });
  return { ok: true, message: "Gutscheine werden erneut angelegt." };
}
