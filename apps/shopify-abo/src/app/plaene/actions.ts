"use server";

import { createPlan, getPlan, listPlans, setPlanProducts, updatePlan, withShop } from "@bnz-abo/db";
import { db } from "@/lib/db";
import { BRANDNOOZ_PLANS } from "@/lib/plans/brandnooz-plans";
import { enqueuePlanSync } from "@/lib/plans/jobs";
import { parsePlanForm, parsePlanProducts } from "@/lib/plans/plan-form";
import { authenticateAdmin, type AdminContext } from "@/lib/shopify/auth";
import { SessionTokenError } from "@/lib/shopify/session-token";

export type ActionResult =
  | { ok: true; id?: string; message: string }
  | { ok: false; message: string; fieldErrors?: Record<string, string> };

/**
 * Server-Aktionen haben kein id_token in der URL: Der Editor holt vor dem Absenden ein frisches
 * Session-Token bei App Bridge und schickt es als Feld „idToken“ mit.
 */
async function auth(formData: FormData): Promise<AdminContext | ActionResult> {
  const token = formData.get("idToken");
  try {
    return await authenticateAdmin(typeof token === "string" ? token : "");
  } catch (error) {
    if (error instanceof SessionTokenError)
      return { ok: false, message: "Sitzung abgelaufen. Bitte die Seite neu laden." };
    throw error;
  }
}

/** Plan anlegen oder ändern, Produkte zuordnen und die Übertragung nach Shopify einreihen. */
export async function savePlan(formData: FormData): Promise<ActionResult> {
  const ctx = await auth(formData);
  if ("ok" in ctx) return ctx;
  const get = (name: string) => {
    const v = formData.get(name);
    return typeof v === "string" ? v : "";
  };

  const parsed = parsePlanForm(get, { active: get("active") !== "", isGift: get("isGift") !== "" });
  const products = parsePlanProducts(get("products"));
  const fieldErrors = parsed.ok ? {} : { ...parsed.fieldErrors };
  if (!products) fieldErrors.products = "Die Produktauswahl ist ungültig. Bitte neu wählen.";
  if (!parsed.ok || !products)
    return { ok: false, message: "Bitte die markierten Felder prüfen.", fieldErrors };

  const planId = get("planId") || null;
  const id = await withShop(db(), ctx.shopId, async (tx) => {
    let id = planId;
    if (id) {
      if (!(await getPlan(tx, id))) return null;
      await updatePlan(tx, id, parsed.data);
    } else {
      id = await createPlan(tx, ctx.shopId, parsed.data);
    }
    await setPlanProducts(tx, ctx.shopId, id, products);
    await enqueuePlanSync(tx, ctx.shopId, id);
    return id;
  });
  if (!id) return { ok: false, message: "Diesen Plan gibt es nicht mehr." };
  return { ok: true, id, message: "Gespeichert. Die Übertragung nach Shopify läuft." };
}

/** Brandnooz-Pläne als Vorlage anlegen – nur, solange der Shop noch keine Pläne hat. */
export async function createBrandnoozPlans(formData: FormData): Promise<ActionResult> {
  const ctx = await auth(formData);
  if ("ok" in ctx) return ctx;
  const created = await withShop(db(), ctx.shopId, async (tx) => {
    if ((await listPlans(tx)).length > 0) return 0;
    for (const plan of BRANDNOOZ_PLANS) {
      const id = await createPlan(tx, ctx.shopId, plan);
      await enqueuePlanSync(tx, ctx.shopId, id);
    }
    return BRANDNOOZ_PLANS.length;
  });
  if (created === 0) return { ok: false, message: "Es gibt schon Pläne – Vorlage nicht angelegt." };
  return {
    ok: true,
    message: `${created} Pläne angelegt. Bitte jedem Plan noch die Produkte zuordnen.`,
  };
}
