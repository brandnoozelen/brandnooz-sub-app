"use server";

import type { CustomerAction } from "@bnz-abo/core";
import { getShopSettings, shopSettings, withShop } from "@bnz-abo/db";
import { authAction, field, type ActionResult } from "@/lib/action-auth";
import { db } from "@/lib/db";
import { parsePortalSettings } from "@/lib/portal/settings-form";

/** Kundenportal: Pausen, Hinweis, erlaubte Aktionen, Adresse für Hinweise an Brandnooz */
export async function savePortalSettingsAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const checked = formData.getAll("actions").filter((v): v is string => typeof v === "string");
  return withShop(db(), ctx.shopId, async (tx) => {
    const current = await getShopSettings(tx, ctx.shopId);
    const parsed = parsePortalSettings(
      field(formData),
      checked,
      current.customerActions as CustomerAction[],
    );
    if (!parsed.ok)
      return {
        ok: false,
        message: "Bitte die markierten Felder prüfen.",
        fieldErrors: parsed.fieldErrors,
      };
    await tx.update(shopSettings).set({ ...parsed.data, updatedAt: new Date() });
    return { ok: true, message: "Kundenportal gespeichert." };
  });
}
