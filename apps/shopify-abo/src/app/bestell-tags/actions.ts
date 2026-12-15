"use server";

import { saveOrderTagSettings, withShop } from "@bnz-abo/db";
import { authAction, field, type ActionResult } from "@/lib/action-auth";
import { db } from "@/lib/db";
import { parseOrderTagSettings } from "@/lib/orders/settings-form";

/** Tag-Namen und Quellen für Prime/Alkohol speichern (A8) */
export async function saveOrderTagsAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const parsed = parseOrderTagSettings(field(formData), (name) => formData.get(name) !== null);
  if (!parsed.ok)
    return {
      ok: false,
      message: "Bitte die markierten Felder prüfen.",
      fieldErrors: parsed.fieldErrors,
    };
  await withShop(db(), ctx.shopId, (tx) => saveOrderTagSettings(tx, ctx.shopId, parsed.data));
  return { ok: true, message: "Bestell-Tags gespeichert." };
}
