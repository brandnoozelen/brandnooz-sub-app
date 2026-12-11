"use server";

import { addMonths, berlinDay, defaultEdition } from "@bnz-abo/core";
import {
  deleteEdition,
  getShopSettings,
  listEditions,
  saveEdition,
  shopSettings,
  withShop,
} from "@bnz-abo/db";
import { authAction, field, type ActionResult } from "@/lib/action-auth";
import { db } from "@/lib/db";
import { parseEditionForm, parseStartSettings } from "@/lib/editions/form";
import { enqueueStorefrontConfig } from "@/lib/storefront/config";

const INVALID = "Bitte die markierten Felder prüfen.";

/** Ausgabe anlegen oder ändern; danach Produkt-Block aktualisieren */
export async function saveEditionAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const parsed = parseEditionForm(field(formData));
  if (!parsed.ok) return { ok: false, message: INVALID, fieldErrors: parsed.fieldErrors };
  await withShop(db(), ctx.shopId, async (tx) => {
    await saveEdition(tx, ctx.shopId, parsed.data);
    await enqueueStorefrontConfig(tx, ctx.shopId);
  });
  return { ok: true, message: `${parsed.data.title} gespeichert.` };
}

export async function deleteEditionAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const month = field(formData)("month");
  await withShop(db(), ctx.shopId, async (tx) => {
    await deleteEdition(tx, month);
    await enqueueStorefrontConfig(tx, ctx.shopId);
  });
  return { ok: true, message: "Ausgabe gelöscht." };
}

/** Fehlende Ausgaben für diesen und die nächsten 6 Monate nach Vorgabe (15.–15.) anlegen */
export async function createDefaultEditions(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const thisMonth = berlinDay(new Date()).slice(0, 7);
  const created = await withShop(db(), ctx.shopId, async (tx) => {
    const existing = new Set((await listEditions(tx)).map((e) => e.month));
    let n = 0;
    for (let i = 0; i <= 6; i++) {
      const month = addMonths(thisMonth, i);
      if (existing.has(month)) continue;
      await saveEdition(tx, ctx.shopId, defaultEdition(month));
      n++;
    }
    if (n > 0) await enqueueStorefrontConfig(tx, ctx.shopId);
    return n;
  });
  return created === 0
    ? { ok: true, message: "Alle Ausgaben sind schon angelegt." }
    : { ok: true, message: `${created} Ausgaben angelegt.` };
}

/** Welpenschutz und Feiertage für den ersten Termin */
export async function saveStartSettings(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const parsed = parseStartSettings(field(formData));
  if (!parsed.ok) return { ok: false, message: INVALID, fieldErrors: parsed.fieldErrors };
  await withShop(db(), ctx.shopId, async (tx) => {
    await getShopSettings(tx, ctx.shopId);
    await tx.update(shopSettings).set(parsed.data);
  });
  return { ok: true, message: "Einstellungen gespeichert. Sie gelten für neue Abschlüsse." };
}
