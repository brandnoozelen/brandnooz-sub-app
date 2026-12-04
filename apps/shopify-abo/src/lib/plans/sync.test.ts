import type { PlanTerms } from "@bnz-abo/core";
import { describe, expect, it, vi } from "vitest";
import type { AdminClient } from "../shopify/admin-api";
import { PlanSyncError, syncPlan, type PlanForSync } from "./sync";

const terms: PlanTerms = {
  name: "Classic monatlich",
  intervalUnit: "month",
  intervalCount: 1,
  discount: { type: "none" },
  discountSteps: [],
  minDeliveries: null,
  maxDeliveries: null,
  setupFee: 0,
  minOrderValue: null,
  shipping: "normal",
  fixed: { days: [21], cutoffDays: 0 },
};
const plan: PlanForSync = {
  id: "p1",
  terms,
  position: 0,
  shopifyGroupGid: null,
  shopifyPlanGid: null,
  productGids: ["gid://shopify/Product/1"],
  variantGids: [],
};

function client(responses: unknown[]) {
  const graphql = vi.fn();
  for (const r of responses) graphql.mockResolvedValueOnce(r);
  return { admin: { graphql } as unknown as AdminClient, graphql };
}

describe("syncPlan", () => {
  it("legt die Gruppe mit Plan und Produkten an", async () => {
    const { admin, graphql } = client([
      {
        sellingPlanGroupCreate: {
          sellingPlanGroup: {
            id: "gid://shopify/SellingPlanGroup/9",
            sellingPlans: { nodes: [{ id: "gid://shopify/SellingPlan/7" }] },
          },
          userErrors: [],
        },
      },
    ]);
    expect(await syncPlan(admin, plan)).toEqual({
      groupGid: "gid://shopify/SellingPlanGroup/9",
      planGid: "gid://shopify/SellingPlan/7",
    });
    const vars = graphql.mock.calls[0]![1];
    expect(vars.input.merchantCode).toBe("bnz-abo-p1");
    expect(vars.input.sellingPlansToCreate[0].billingPolicy.recurring.anchors).toEqual([
      { type: "MONTHDAY", day: 21 },
    ]);
    expect(vars.resources.productIds).toEqual(["gid://shopify/Product/1"]);
  });

  it("ändert und gleicht Produkte ab (hinzufügen und entfernen)", async () => {
    const { admin, graphql } = client([
      { sellingPlanGroupUpdate: { userErrors: [] } },
      {
        sellingPlanGroup: {
          products: { nodes: [{ id: "gid://shopify/Product/OLD" }] },
          productVariants: { nodes: [] },
        },
      },
      { sellingPlanGroupAddProducts: { userErrors: [] } },
      { sellingPlanGroupRemoveProducts: { userErrors: [] } },
    ]);
    await syncPlan(admin, { ...plan, shopifyGroupGid: "G", shopifyPlanGid: "P" });
    expect(graphql.mock.calls[0]![1].input.sellingPlansToUpdate[0].id).toBe("P");
    expect(graphql.mock.calls[2]![1]).toEqual({ id: "G", ids: ["gid://shopify/Product/1"] });
    expect(graphql.mock.calls[3]![1]).toEqual({ id: "G", ids: ["gid://shopify/Product/OLD"] });
    expect(graphql).toHaveBeenCalledTimes(4);
  });

  it("meldet userErrors und nicht abbildbare Pläne", async () => {
    const { admin } = client([
      {
        sellingPlanGroupCreate: {
          sellingPlanGroup: null,
          userErrors: [{ message: "Name zu lang" }],
        },
      },
    ]);
    await expect(syncPlan(admin, plan)).rejects.toThrow(/Name zu lang/);
    const two = {
      ...terms,
      discountSteps: [
        { from: 2, discount: { type: "none" as const } },
        { from: 3, discount: { type: "none" as const } },
      ],
    };
    await expect(syncPlan(client([]).admin, { ...plan, terms: two })).rejects.toBeInstanceOf(
      PlanSyncError,
    );
  });
});
