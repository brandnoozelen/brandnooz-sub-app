import { getPlan, listPlanProducts, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { db } from "@/lib/db";
import { planToFormValues, STEP_ROWS, type PlanProductTarget } from "@/lib/plans/plan-form";
import { SessionBounce } from "../../session-bounce";
import { PlanEditor } from "../plan-editor";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Neuer Plan: monatlich am 21., 2 Pausen je Jahr (Brandnooz-Standard). */
const NEW_VALUES: Record<string, string> = {
  intervalCount: "1",
  intervalUnit: "month",
  discountType: "none",
  fixedDays: "21",
  fixedCutoff: "0",
  pauseLimitPerYear: "2",
  prepaidAfter: "end",
  giftQuantity: "1",
  giftDelivery: "1",
  ...Object.fromEntries(Array.from({ length: STEP_ROWS }, (_, i) => [`stepType${i}`, "none"])),
};

interface Props {
  params: Promise<{ id: string }>;
  searchParams: AdminSearchParams;
}

export default async function PlanPage({ params, searchParams }: Props) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const { id } = await params;

  if (id === "neu")
    return <PlanEditor planId={null} values={NEW_VALUES} active isGift={false} products={[]} />;

  const loaded = UUID.test(id)
    ? await withShop(db(), ctx.shopId, async (tx) => {
        const plan = await getPlan(tx, id);
        return plan ? { plan, products: await listPlanProducts(tx, id) } : null;
      })
    : null;
  if (!loaded) {
    return (
      <s-page heading="Plan nicht gefunden">
        <s-section>
          <s-paragraph>Diesen Plan gibt es nicht (mehr).</s-paragraph>
          <s-button href="/plaene">Zu den Plänen</s-button>
        </s-section>
      </s-page>
    );
  }

  const { plan, products } = loaded;
  const targets: PlanProductTarget[] = products.map((p) =>
    p.productGid
      ? { productGid: p.productGid, title: p.title }
      : { variantGid: p.variantGid!, title: p.title },
  );
  return (
    <PlanEditor
      planId={plan.id}
      values={planToFormValues({ ...plan, setupFee: 0, minOrderValue: null, shipping: "normal" })}
      active={plan.active}
      isGift={plan.isGift}
      products={targets}
      sync={{
        syncedAt: plan.syncedAt?.toISOString() ?? null,
        error: plan.syncError,
        inShopify: plan.shopifyGroupGid !== null,
      }}
    />
  );
}
