import { randomBytes } from "node:crypto";
import { orderTags, voucherCode, type OrderTagSettings } from "@bnz-abo/core";
import {
  enqueueJob,
  orderContext,
  orderModuleSettings,
  planCoolVouchers,
  type Tx,
} from "@bnz-abo/db";
import { z } from "zod";
import type { AdminClient } from "../shopify/admin-api";

/*
 * Bestell-Tags für easyDHL (A8): Neukunde, Prime, Alkohol, Abonnent, Geschenk und `payment-ok`,
 * sobald die Bestellung bezahlt ist (auch 0 €). „Gratisbox“ setzt der Gratis-Artikel-Job (A3).
 * Läuft nach orders/create und orders/paid sowie nach jeder Abbuchung der App (mit Abo-Kennung).
 * Danach: Cool-Gutscheine vormerken, wenn die bezahlte Bestellung ein Cool-Paket enthält.
 */

export const ORDER_TAGS_JOB = "order_tags";
export const COOL_VOUCHER_JOB = "cool_vouchers";

export const orderTagsPayload = z.object({
  orderGid: z.string().regex(/^gid:\/\/shopify\/Order\/\d+$/),
  contractId: z.uuid().nullish(),
});
export type OrderTagsJob = z.infer<typeof orderTagsPayload>;

const ORDER = /* GraphQL */ `
  query AboOrderTags(
    $id: ID!
    $withPrime: Boolean!
    $primeNs: String!
    $primeKey: String!
    $withAlcohol: Boolean!
    $alcoholNs: String!
    $alcoholKey: String!
  ) {
    order(id: $id) {
      id
      name
      email
      createdAt
      cancelledAt
      displayFinancialStatus
      tags
      customer {
        id
        email
        numberOfOrders
        tags
        prime: metafield(namespace: $primeNs, key: $primeKey) @include(if: $withPrime) {
          value
        }
        alcohol: metafield(namespace: $alcoholNs, key: $alcoholKey) @include(if: $withAlcohol) {
          value
        }
      }
      lineItems(first: 100) {
        nodes {
          quantity
          variant {
            id
          }
          sellingPlan {
            sellingPlanId
          }
        }
      }
    }
  }
`;

const TAGS_ADD = /* GraphQL */ `
  mutation AboOrderTagsAdd($id: ID!, $tags: [String!]!) {
    tagsAdd(id: $id, tags: $tags) {
      userErrors {
        message
      }
    }
  }
`;

interface OrderData {
  order: {
    id: string;
    name: string;
    email: string | null;
    createdAt: string;
    cancelledAt: string | null;
    displayFinancialStatus: string | null;
    tags: string[];
    customer: {
      id: string;
      email: string | null;
      numberOfOrders: string | number;
      tags: string[];
      prime?: { value: string | null } | null;
      alcohol?: { value: string | null } | null;
    } | null;
    lineItems: {
      nodes: {
        quantity: number;
        variant: { id: string } | null;
        sellingPlan: { sellingPlanId: string | null } | null;
      }[];
    };
  } | null;
}

const split = (key: string) => {
  const [ns = "", k = ""] = key.split(".");
  return { ns, k };
};

/** Variablen der Abfrage: Metafelder nur abfragen, wenn eingestellt */
export function orderVariables(orderGid: string, tags: OrderTagSettings) {
  const prime = split(tags.primeSource.metafield);
  const alcohol = split(tags.alcoholSource.metafield);
  return {
    id: orderGid,
    withPrime: tags.primeSource.metafield !== "",
    primeNs: prime.ns || "-",
    primeKey: prime.k || "-",
    withAlcohol: tags.alcoholSource.metafield !== "",
    alcoholNs: alcohol.ns || "-",
    alcoholKey: alcohol.k || "-",
  };
}

const newCode = (prefix: string) => voucherCode(prefix, randomBytes(8));

export async function runOrderTags(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  job: OrderTagsJob,
  makeCode: (prefix: string) => string = newCode,
): Promise<Record<string, unknown>> {
  const settings = await orderModuleSettings(tx, shopId);
  const { order } = await admin.graphql<OrderData>(
    ORDER,
    orderVariables(job.orderGid, settings.tags),
  );
  if (!order) return { note: "Bestellung nicht gefunden" };
  const lines = order.lineItems.nodes;
  const sellingPlanGids = lines
    .map((l) => l.sellingPlan?.sellingPlanId)
    .filter((id): id is string => Boolean(id));
  const ctx = await orderContext(tx, {
    orderGid: order.id,
    contractId: job.contractId ?? null,
    customerGid: order.customer?.id ?? null,
    sellingPlanGids,
  });
  const paid = order.displayFinancialStatus === "PAID";
  const cancelled = order.cancelledAt !== null;
  const metafields: Record<string, string | null> = {};
  if (settings.tags.primeSource.metafield)
    metafields[settings.tags.primeSource.metafield] = order.customer?.prime?.value ?? null;
  if (settings.tags.alcoholSource.metafield)
    metafields[settings.tags.alcoholSource.metafield] = order.customer?.alcohol?.value ?? null;
  // Ausgeschaltet (Vorgabe): keine Tags; Cool-Gutscheine laufen unabhängig davon
  const add = !settings.tags.enabled
    ? []
    : orderTags(
        {
          cancelled,
          paid,
          customerOrders: order.customer ? Number(order.customer.numberOfOrders) : null,
          customerTags: order.customer?.tags ?? [],
          metafields,
          subscriber: sellingPlanGids.length > 0 || ctx.contract !== null || ctx.customerSubscribed,
          gift: ctx.giftPlan || (ctx.contract?.gift ?? false),
          existingTags: order.tags,
        },
        settings.tags,
      );
  if (add.length > 0) {
    const r = await admin.graphql<{ tagsAdd: { userErrors: { message: string }[] } }>(TAGS_ADD, {
      id: order.id,
      tags: add,
    });
    if (r.tagsAdd.userErrors.length > 0)
      throw new Error(`Tags: ${r.tagsAdd.userErrors.map((e) => e.message).join("; ")}`);
  }

  // Cool: erst wenn bezahlt, nie für stornierte Bestellungen; Gutscheine brauchen einen Kunden
  let cool: Record<string, unknown> = {};
  const email = order.email ?? order.customer?.email ?? null;
  if (paid && !cancelled && order.customer && email) {
    const planned = await planCoolVouchers(
      tx,
      shopId,
      {
        orderGid: order.id,
        orderName: order.name,
        customerGid: order.customer.id,
        email,
        purchasedAt: new Date(order.createdAt),
        lines: lines.map((l) => ({ variantGid: l.variant?.id ?? null, quantity: l.quantity })),
      },
      makeCode,
    );
    if (planned.total > 0) {
      cool = { vouchers: planned.total, open: planned.open };
      if (planned.open > 0)
        await enqueueJob(tx, {
          shopId,
          type: COOL_VOUCHER_JOB,
          payload: { orderGid: order.id },
        });
    }
  }
  return { order: order.name, added: add, paid, ...cool };
}
