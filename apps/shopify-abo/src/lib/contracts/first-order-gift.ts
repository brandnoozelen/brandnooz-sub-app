import type { AdminClient } from "../shopify/admin-api";

/*
 * Gratis-Artikel zur Erstbestellung (Plan `gift` mit `delivery` 1, z. B. Kampagne „Gratisbox“):
 * Bestellung per Order-Edit um die Variante ergänzen, 100 % rabattiert, ohne Mail an den Kunden,
 * und mit dem Tag „Gratisbox“ fürs Lager versehen. Idempotent: Liegt die Variante schon kostenlos in
 * der Bestellung, wird nur der Tag ergänzt.
 */

export const FIRST_ORDER_GIFT_JOB = "first_order_gift";
export const GIFT_TAG = "Gratisbox";

export interface GiftJob {
  orderGid: string;
  variantId: string;
  quantity: number;
}

interface UserError {
  message: string;
}

function check(errors: UserError[] | undefined, what: string): void {
  if (errors && errors.length > 0)
    throw new Error(`${what}: ${errors.map((e) => e.message).join("; ")}`);
}

const ORDER = /* GraphQL */ `
  query AboGiftOrder($id: ID!) {
    order(id: $id) {
      id
      cancelledAt
      lineItems(first: 100) {
        nodes {
          variant {
            id
          }
          currentQuantity
          discountedTotalSet {
            shopMoney {
              amount
            }
          }
        }
      }
    }
  }
`;

const BEGIN = /* GraphQL */ `
  mutation AboGiftBegin($id: ID!) {
    orderEditBegin(id: $id) {
      calculatedOrder {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

const ADD = /* GraphQL */ `
  mutation AboGiftAdd($id: ID!, $variantId: ID!, $quantity: Int!) {
    orderEditAddVariant(
      id: $id
      variantId: $variantId
      quantity: $quantity
      allowDuplicates: true
    ) {
      calculatedLineItem {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

const DISCOUNT = /* GraphQL */ `
  mutation AboGiftDiscount($id: ID!, $lineItemId: ID!) {
    orderEditAddLineItemDiscount(
      id: $id
      lineItemId: $lineItemId
      discount: { percentValue: 100, description: "Gratis zum Abo" }
    ) {
      userErrors {
        message
      }
    }
  }
`;

const COMMIT = /* GraphQL */ `
  mutation AboGiftCommit($id: ID!) {
    orderEditCommit(id: $id, notifyCustomer: false, staffNote: "Gratis-Artikel aus dem Abo-Plan") {
      order {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

const TAG = /* GraphQL */ `
  mutation AboGiftTag($id: ID!, $tags: [String!]!) {
    tagsAdd(id: $id, tags: $tags) {
      userErrors {
        message
      }
    }
  }
`;

export async function addFirstOrderGift(
  admin: AdminClient,
  job: GiftJob,
): Promise<{ added: boolean; note?: string }> {
  const { order } = await admin.graphql<{
    order: {
      cancelledAt: string | null;
      lineItems: {
        nodes: {
          variant: { id: string } | null;
          currentQuantity: number;
          discountedTotalSet: { shopMoney: { amount: string } };
        }[];
      };
    } | null;
  }>(ORDER, { id: job.orderGid });
  if (!order) throw new Error(`Bestellung ${job.orderGid} nicht gefunden`);
  if (order.cancelledAt) return { added: false, note: "Bestellung storniert" };

  const present = order.lineItems.nodes.some(
    (l) =>
      l.variant?.id === job.variantId &&
      l.currentQuantity > 0 &&
      Number(l.discountedTotalSet.shopMoney.amount) === 0,
  );
  if (!present) {
    const begin = await admin.graphql<{
      orderEditBegin: { calculatedOrder: { id: string } | null; userErrors: UserError[] };
    }>(BEGIN, { id: job.orderGid });
    check(begin.orderEditBegin.userErrors, "Bearbeiten beginnen");
    const calcId = begin.orderEditBegin.calculatedOrder?.id;
    if (!calcId) throw new Error("Bearbeiten beginnen: keine ID");

    const add = await admin.graphql<{
      orderEditAddVariant: { calculatedLineItem: { id: string } | null; userErrors: UserError[] };
    }>(ADD, { id: calcId, variantId: job.variantId, quantity: job.quantity });
    check(add.orderEditAddVariant.userErrors, "Artikel hinzufügen");
    const lineItemId = add.orderEditAddVariant.calculatedLineItem?.id;
    if (!lineItemId) throw new Error("Artikel hinzufügen: keine ID");

    const discount = await admin.graphql<{
      orderEditAddLineItemDiscount: { userErrors: UserError[] };
    }>(DISCOUNT, { id: calcId, lineItemId });
    check(discount.orderEditAddLineItemDiscount.userErrors, "Rabatt");

    const commit = await admin.graphql<{ orderEditCommit: { userErrors: UserError[] } }>(COMMIT, {
      id: calcId,
    });
    check(commit.orderEditCommit.userErrors, "Speichern");
  }

  const tag = await admin.graphql<{ tagsAdd: { userErrors: UserError[] } }>(TAG, {
    id: job.orderGid,
    tags: [GIFT_TAG],
  });
  check(tag.tagsAdd.userErrors, "Tag");
  return { added: !present };
}
