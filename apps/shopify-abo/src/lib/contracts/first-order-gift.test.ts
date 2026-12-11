import { describe, expect, it } from "vitest";
import type { AdminClient } from "../shopify/admin-api";
import { addFirstOrderGift, GIFT_TAG } from "./first-order-gift";

function fakeAdmin(lineItems: unknown[], cancelledAt: string | null = null) {
  const calls: { op: string; vars: Record<string, unknown> | undefined }[] = [];
  const admin: AdminClient = {
    graphql<T>(query: string, vars?: Record<string, unknown>): Promise<T> {
      const op = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "?";
      calls.push({ op, vars });
      const data: Record<string, unknown> = {
        AboGiftOrder: { order: { cancelledAt, lineItems: { nodes: lineItems } } },
        AboGiftBegin: { orderEditBegin: { calculatedOrder: { id: "calc1" }, userErrors: [] } },
        AboGiftAdd: { orderEditAddVariant: { calculatedLineItem: { id: "cli1" }, userErrors: [] } },
        AboGiftDiscount: { orderEditAddLineItemDiscount: { userErrors: [] } },
        AboGiftCommit: { orderEditCommit: { userErrors: [] } },
        AboGiftTag: { tagsAdd: { userErrors: [] } },
      };
      return Promise.resolve(data[op] as T);
    },
  };
  return { admin, calls };
}

const job = {
  orderGid: "gid://shopify/Order/7",
  variantId: "gid://shopify/ProductVariant/50",
  quantity: 1,
};

describe("addFirstOrderGift", () => {
  it("fügt den Artikel 100 % rabattiert hinzu und setzt den Tag", async () => {
    const { admin, calls } = fakeAdmin([]);
    expect(await addFirstOrderGift(admin, job)).toEqual({ added: true });
    expect(calls.map((c) => c.op)).toEqual([
      "AboGiftOrder",
      "AboGiftBegin",
      "AboGiftAdd",
      "AboGiftDiscount",
      "AboGiftCommit",
      "AboGiftTag",
    ]);
    expect(calls[2]!.vars).toMatchObject({ id: "calc1", variantId: job.variantId, quantity: 1 });
    expect(calls[5]!.vars).toEqual({ id: job.orderGid, tags: [GIFT_TAG] });
  });

  it("Wiederholung: Artikel schon gratis drin → nur Tag", async () => {
    const { admin, calls } = fakeAdmin([
      {
        variant: { id: job.variantId },
        currentQuantity: 1,
        discountedTotalSet: { shopMoney: { amount: "0.0" } },
      },
    ]);
    expect(await addFirstOrderGift(admin, job)).toEqual({ added: false });
    expect(calls.map((c) => c.op)).toEqual(["AboGiftOrder", "AboGiftTag"]);
  });

  it("stornierte Bestellung bleibt unangetastet", async () => {
    const { admin, calls } = fakeAdmin([], "2027-01-11T00:00:00Z");
    expect((await addFirstOrderGift(admin, job)).added).toBe(false);
    expect(calls).toHaveLength(1);
  });
});
