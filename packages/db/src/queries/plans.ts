import type { PlanTerms } from "@bnz-abo/core/subscriptions";
import { and, asc, eq } from "drizzle-orm";
import type { Tx } from "../client.js";
import { planProducts, plans } from "../schema/index.js";

export type Plan = typeof plans.$inferSelect;

/** Eingabe aus dem Plan-Editor: Bedingungen plus Brandnooz-Einstellungen */
export type PlanInput = PlanTerms & {
  active: boolean;
  isGift: boolean;
  pauseLimitPerYear: number | null;
};

function columns(input: PlanInput) {
  return {
    name: input.name,
    intervalUnit: input.intervalUnit,
    intervalCount: input.intervalCount,
    discount: input.discount,
    discountSteps: input.discountSteps,
    minDeliveries: input.minDeliveries,
    maxDeliveries: input.maxDeliveries,
    gift: input.gift ?? null,
    trial: input.trial ?? null,
    fixed: input.fixed ?? null,
    prepaid: input.prepaid ?? null,
    isGift: input.isGift,
    pauseLimitPerYear: input.pauseLimitPerYear,
    active: input.active,
  };
}

export async function createPlan(tx: Tx, shopId: string, input: PlanInput): Promise<string> {
  const [row] = await tx
    .insert(plans)
    .values({ shopId, ...columns(input) })
    .returning({ id: plans.id });
  return row!.id;
}

/** Ändern setzt den Sync zurück – der Plan muss neu nach Shopify übertragen werden. */
export async function updatePlan(tx: Tx, id: string, input: PlanInput): Promise<void> {
  await tx
    .update(plans)
    .set({ ...columns(input), syncedAt: null })
    .where(eq(plans.id, id));
}

export async function listPlans(tx: Tx): Promise<Plan[]> {
  return tx.select().from(plans).orderBy(asc(plans.position), asc(plans.createdAt));
}

export async function getPlan(tx: Tx, id: string): Promise<Plan | null> {
  const [row] = await tx.select().from(plans).where(eq(plans.id, id));
  return row ?? null;
}

export async function getPlanByShopifyPlanGid(tx: Tx, gid: string): Promise<Plan | null> {
  const [row] = await tx.select().from(plans).where(eq(plans.shopifyPlanGid, gid));
  return row ?? null;
}

/** Bedingungen eines Plans, wie sie beim Abschluss am Vertrag festgehalten werden */
export function planTerms(plan: Plan): PlanTerms {
  return {
    name: plan.name,
    intervalUnit: plan.intervalUnit,
    intervalCount: plan.intervalCount,
    discount: plan.discount,
    discountSteps: plan.discountSteps,
    minDeliveries: plan.minDeliveries,
    maxDeliveries: plan.maxDeliveries,
    setupFee: 0,
    minOrderValue: null,
    shipping: "normal",
    gift: plan.gift,
    trial: plan.trial,
    fixed: plan.fixed,
    prepaid: plan.prepaid,
  };
}

/** Produkte/Varianten eines Plans ersetzen (Plan-Editor). */
export async function setPlanProducts(
  tx: Tx,
  shopId: string,
  planId: string,
  targets: { productGid?: string; variantGid?: string; title?: string }[],
): Promise<void> {
  await tx.delete(planProducts).where(eq(planProducts.planId, planId));
  if (targets.length === 0) return;
  await tx.insert(planProducts).values(
    targets.map((t) => ({
      shopId,
      planId,
      productGid: t.productGid ?? null,
      variantGid: t.variantGid ?? null,
      title: t.title ?? "",
    })),
  );
  await tx.update(plans).set({ syncedAt: null }).where(eq(plans.id, planId));
}

export async function listPlanProducts(tx: Tx, planId: string) {
  return tx.select().from(planProducts).where(eq(planProducts.planId, planId));
}

export async function markPlanSynced(
  tx: Tx,
  id: string,
  result: { groupGid: string; planGid: string } | { error: string },
): Promise<void> {
  await tx
    .update(plans)
    .set(
      "error" in result
        ? { syncError: result.error }
        : {
            shopifyGroupGid: result.groupGid,
            shopifyPlanGid: result.planGid,
            syncedAt: new Date(),
            syncError: null,
          },
    )
    .where(and(eq(plans.id, id)));
}
