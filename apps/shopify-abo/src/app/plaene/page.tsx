import { listPlans, sql, withShop, planProducts, type Plan } from "@bnz-abo/db";
import { formatPrice } from "@bnz-abo/core";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { db } from "@/lib/db";
import { SessionBounce } from "../session-bounce";
import { TemplateButton } from "./template-button";

const UNIT: Record<Plan["intervalUnit"], [string, string]> = {
  day: ["Tag", "Tage"],
  week: ["Woche", "Wochen"],
  month: ["Monat", "Monate"],
  year: ["Jahr", "Jahre"],
};

/** Kurzbeschreibung für die Liste, z. B. „am 21. · Prepaid 6 · Geschenk“ */
function summary(plan: Plan): string {
  const parts: string[] = [];
  if (plan.fixed) parts.push(`am ${plan.fixed.days.map((d) => `${d}.`).join(", ")}`);
  else {
    const [one, many] = UNIT[plan.intervalUnit];
    parts.push(plan.intervalCount === 1 ? `jeden ${one}` : `alle ${plan.intervalCount} ${many}`);
  }
  if (plan.prepaid) parts.push(`Prepaid ${plan.prepaid.deliveries}`);
  if (plan.isGift) parts.push("Geschenk");
  const d = plan.discount;
  if (d.type === "percent") parts.push(`${d.value} % Rabatt`);
  else if (d.type === "amount") parts.push(`${formatPrice(d.value)} Rabatt`);
  else if (d.type === "fixed") parts.push(`Festpreis ${formatPrice(d.value)}`);
  if (plan.discountSteps.length > 0) parts.push("mit Staffel");
  if (plan.minDeliveries) parts.push(`mind. ${plan.minDeliveries} Lieferungen`);
  return parts.join(" · ");
}

function SyncBadge({ plan }: { plan: Plan }) {
  if (plan.syncError) return <s-badge tone="critical">Fehler bei Shopify</s-badge>;
  if (!plan.syncedAt) return <s-badge tone="info">Wird übertragen</s-badge>;
  return <s-badge tone="success">In Shopify</s-badge>;
}

export default async function PlansPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;

  const { plans, productCounts } = await withShop(db(), ctx.shopId, async (tx) => {
    const counts = await tx
      .select({ planId: planProducts.planId, n: sql<number>`count(*)::int` })
      .from(planProducts)
      .groupBy(planProducts.planId);
    return {
      plans: await listPlans(tx),
      productCounts: new Map(counts.map((c) => [c.planId, c.n])),
    };
  });

  return (
    <s-page heading="Abo-Pläne">
      <s-button slot="primary-action" variant="primary" href="/plaene/neu">
        Plan anlegen
      </s-button>
      {plans.length === 0 ? (
        <s-section>
          <s-paragraph>
            Noch keine Pläne. Lege einen Plan an oder übernimm die Brandnooz-Vorlage (monatlich,
            Prepaid und Geschenk 3/6/12, Kampagne „erste Box gratis“).
          </s-paragraph>
          <TemplateButton />
        </s-section>
      ) : (
        <s-section padding="none">
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Plan</s-table-header>
              <s-table-header>Bedingungen</s-table-header>
              <s-table-header format="numeric">Produkte</s-table-header>
              <s-table-header>Status</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {plans.map((plan) => {
                const products = productCounts.get(plan.id) ?? 0;
                return (
                  <s-table-row key={plan.id}>
                    <s-table-cell>
                      <s-link href={`/plaene/${plan.id}`}>{plan.name}</s-link>
                    </s-table-cell>
                    <s-table-cell>{summary(plan)}</s-table-cell>
                    <s-table-cell>{products}</s-table-cell>
                    <s-table-cell>
                      <s-stack direction="inline" gap="small-200">
                        {plan.active ? <SyncBadge plan={plan} /> : <s-badge>Inaktiv</s-badge>}
                        {plan.active && products === 0 && (
                          <s-badge tone="warning">Ohne Produkt</s-badge>
                        )}
                      </s-stack>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        </s-section>
      )}
    </s-page>
  );
}
