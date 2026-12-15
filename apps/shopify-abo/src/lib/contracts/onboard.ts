import {
  berlinDay,
  firstRenewal,
  isHolidayRegion,
  isMonth,
  parsePrice,
  type GiftInfo,
} from "@bnz-abo/core";
import {
  createContract,
  enqueueMail,
  getContractByShopifyGid,
  getPlanByShopifyPlanGid,
  getShopSettings,
  listEditions,
  planTerms,
  type Keyring,
  type NewContract,
  type Plan,
  type ShopSettings,
  type Tx,
} from "@bnz-abo/db";
import type { AdminClient } from "../shopify/admin-api";
import { attribute, PROPERTY, type Attributes } from "./properties";

/*
 * Abschluss im Checkout (Webhook subscription_contracts/create, Konzept §5 und Sprint A3): Vertrag
 * aus Shopify lesen, in der App anlegen, ersten Abbuchungstermin aus Startausgabe und Welpenschutz
 * berechnen und in Shopify setzen. Shopify bucht nie selbst ab – die Abbuchung stößt die App an
 * (A4, lib/billing), deshalb ist nach dem Abschluss genau dieser eine Termin maßgeblich.
 */

export interface ShopifyContract {
  id: string;
  createdAt: string;
  status: string;
  nextBillingDate: string | null;
  customer: { id: string; defaultEmailAddress: { emailAddress: string | null } | null } | null;
  originOrder: {
    id: string;
    createdAt: string;
    email: string | null;
    lineItems: {
      nodes: {
        variant: { id: string } | null;
        sellingPlan: { sellingPlanId: string | null } | null;
        customAttributes: Attributes;
      }[];
    };
  } | null;
  lines: {
    nodes: {
      id: string;
      variantId: string | null;
      title: string;
      variantTitle: string | null;
      sku: string | null;
      quantity: number;
      sellingPlanId: string | null;
      currentPrice: { amount: string };
      pricingPolicy: { basePrice: { amount: string } } | null;
      customAttributes: Attributes;
    }[];
  };
}

export const CONTRACT_QUERY = /* GraphQL */ `
  query AboContract($id: ID!) {
    subscriptionContract(id: $id) {
      id
      createdAt
      status
      nextBillingDate
      customer {
        id
        defaultEmailAddress {
          emailAddress
        }
      }
      originOrder {
        id
        createdAt
        email
        lineItems(first: 50) {
          nodes {
            variant {
              id
            }
            sellingPlan {
              sellingPlanId
            }
            customAttributes {
              key
              value
            }
          }
        }
      }
      lines(first: 50) {
        nodes {
          id
          variantId
          title
          variantTitle
          sku
          quantity
          sellingPlanId
          currentPrice {
            amount
          }
          pricingPolicy {
            basePrice {
              amount
            }
          }
          customAttributes {
            key
            value
          }
        }
      }
    }
  }
`;

const SET_NEXT_BILLING = /* GraphQL */ `
  mutation AboSetNextBilling($id: ID!, $date: DateTime!) {
    subscriptionContractSetNextBillingDate(contractId: $id, date: $date) {
      contract {
        id
        nextBillingDate
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const STATUS: Record<string, NewContract["status"]> = {
  ACTIVE: "active",
  PAUSED: "paused",
  CANCELLED: "cancelled",
  EXPIRED: "ended",
  FAILED: "failed",
};

const cents = (amount: string) => parsePrice(amount) ?? 0;

export interface PreparedContract {
  contract: Omit<NewContract, "actor">;
  /** null: Abo endet nach dem bezahlten Block (Geschenk-Prepaid) – keine weitere Abbuchung */
  nextBillingAt: Date | null;
  warnings: string[];
}

/**
 * Vertrag für die App aufbereiten (ohne Datenbank und Netz). `editionMonths` sind die Ausgaben des
 * Shops; eine unbekannte Ausgabe wird ignoriert (Termin wie ohne Wahl) und als Warnung vermerkt.
 */
export function prepareContract(input: {
  shopify: ShopifyContract;
  plan: Plan;
  settings: Pick<ShopSettings, "puppyProtectionDays" | "puppyProtectionMode" | "holidayRegion">;
  editionMonths: string[];
}): PreparedContract {
  const { shopify, plan, settings } = input;
  const warnings: string[] = [];
  const lines = shopify.lines.nodes;
  const planLine = lines.find((l) => l.sellingPlanId === plan.shopifyPlanGid) ?? lines[0];
  const orderLine = shopify.originOrder?.lineItems.nodes.find(
    (l) =>
      l.sellingPlan?.sellingPlanId === plan.shopifyPlanGid &&
      (!planLine?.variantId || l.variant?.id === planLine.variantId),
  );
  const attrs = [...(orderLine?.customAttributes ?? []), ...(planLine?.customAttributes ?? [])];

  let edition = attribute(attrs, PROPERTY.edition);
  if (edition && !(isMonth(edition) && input.editionMonths.includes(edition))) {
    warnings.push(`Unbekannte Ausgabe „${edition}“ – Termin ohne Ausgaben-Wahl berechnet.`);
    edition = null;
  }

  const orderedAt = new Date(shopify.originOrder?.createdAt ?? shopify.createdAt);
  const terms = planTerms(plan);
  const region = isHolidayRegion(settings.holidayRegion) ? settings.holidayRegion : "DE";
  const renewal = firstRenewal({
    orderedAt,
    terms,
    edition,
    puppy: {
      days: settings.puppyProtectionDays,
      mode: settings.puppyProtectionMode === "next" ? "next" : "shift",
      region,
    },
  });

  let giftInfo: GiftInfo | null = null;
  if (plan.isGift) {
    giftInfo = {
      recipientEmail: attribute(attrs, PROPERTY.giftEmail),
      message: (attribute(attrs, PROPERTY.giftMessage) ?? "").slice(0, 500),
      from: attribute(attrs, PROPERTY.giftFrom) ?? "",
    };
  }

  const blocks = plan.prepaid?.deliveries ?? 1;
  const endsAfterBlock = plan.prepaid?.after === "end";
  const nextBillingAt = endsAfterBlock ? null : renewal.at;
  return {
    nextBillingAt,
    warnings,
    contract: {
      email:
        shopify.originOrder?.email ?? shopify.customer?.defaultEmailAddress?.emailAddress ?? "",
      shopifyContractGid: shopify.id,
      shopifyCustomerGid: shopify.customer?.id ?? null,
      planId: plan.id,
      terms,
      billingProvider: "shopify",
      // Neuer Abschluss: die App rechnet ab dem ersten Tag ab (Regel 2 betrifft nur Umzüge)
      billingFrom: berlinDay(orderedAt),
      status: STATUS[shopify.status] ?? "active",
      startedAt: orderedAt,
      nextBillingAt,
      endsAfterDelivery: endsAfterBlock ? blocks : null,
      deliveries: 1,
      prepaidThrough: plan.prepaid ? blocks : null,
      giftInfo,
      startEdition: edition,
      details: {
        edition,
        firstRenewal: nextBillingAt?.toISOString() ?? null,
        ...(nextBillingAt && renewal.protected
          ? { puppyProtection: { regular: renewal.regular.toISOString() } }
          : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      },
      lines: lines.map((l) => ({
        variantGid: l.variantId ?? "",
        title: l.variantTitle ? `${l.title} – ${l.variantTitle}` : l.title,
        sku: l.sku ?? "",
        quantity: l.quantity,
        basePrice: cents(l.pricingPolicy?.basePrice.amount ?? l.currentPrice.amount),
      })),
    },
  };
}

export type OnboardResult =
  | { status: "exists"; contractId: string }
  | { status: "foreign"; note: string }
  | {
      status: "created";
      contractId: string;
      number: number;
      nextBillingAt: string | null;
      warnings: string[];
      gift: { orderGid: string; variantId: string; quantity: number } | null;
    };

/** Vertrag anlegen (idempotent über die Shopify-GID); läuft im Shop-Kontext des Jobs. */
export async function onboardContract(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  contractGid: string,
  keyring: Keyring,
): Promise<OnboardResult> {
  const existing = await getContractByShopifyGid(tx, contractGid);
  if (existing) return { status: "exists", contractId: existing.id };

  const { subscriptionContract: shopify } = await admin.graphql<{
    subscriptionContract: ShopifyContract | null;
  }>(CONTRACT_QUERY, { id: contractGid });
  if (!shopify) throw new Error(`Vertrag ${contractGid} nicht gefunden`);
  // Umzug (A9): Den Vertrag hat die App selbst angelegt; das Abo besteht schon (Job migration_shopify)
  if (shopify.lines.nodes.some((l) => attribute(l.customAttributes, PROPERTY.migration)))
    return { status: "foreign", note: "Umzug – Abo besteht schon in der App" };

  let plan: Plan | null = null;
  for (const line of shopify.lines.nodes) {
    if (!line.sellingPlanId) continue;
    plan = await getPlanByShopifyPlanGid(tx, line.sellingPlanId);
    if (plan) break;
  }
  if (!plan) return { status: "foreign", note: "Kein Plan dieser App am Vertrag" };

  const [settings, editions] = await Promise.all([getShopSettings(tx, shopId), listEditions(tx)]);
  const prepared = prepareContract({
    shopify,
    plan,
    settings,
    editionMonths: editions.map((e) => e.month),
  });

  // Zuerst Shopify, dann die App: Scheitert das Anlegen, rechnet die Wiederholung denselben Termin.
  // Endet das Abo nach dem Block, bleibt Shopifys Termin (der Vertrag läuft dort mit maxCycles aus).
  const next = prepared.nextBillingAt;
  if (
    next &&
    (!shopify.nextBillingDate || new Date(shopify.nextBillingDate).getTime() !== next.getTime())
  ) {
    const r = await admin.graphql<{
      subscriptionContractSetNextBillingDate: { userErrors: { message: string }[] };
    }>(SET_NEXT_BILLING, { id: contractGid, date: next.toISOString() });
    const errors = r.subscriptionContractSetNextBillingDate.userErrors;
    if (errors.length > 0)
      throw new Error(`Termin setzen: ${errors.map((e) => e.message).join("; ")}`);
  }

  const { id, number } = await createContract(
    tx,
    shopId,
    { ...prepared.contract, actor: "system" },
    keyring,
  );

  // Willkommen (A3 → A4 verschoben) und Geschenkmail; verschickt werden sie, sobald der
  // Versandweg feststeht (SMTP oder Klaviyo). Die Mail an den Beschenkten nennt keine Preise.
  const email = prepared.contract.email.trim().toLowerCase();
  if (email) {
    await enqueueMail(tx, shopId, {
      contractId: id,
      template: "subscription_welcome",
      key: "welcome",
      recipient: email,
      data: {
        number,
        nextBillingAt: next?.toISOString() ?? null,
        edition: prepared.contract.startEdition ?? null,
      },
    });
  }
  const recipient = prepared.contract.giftInfo?.recipientEmail?.trim().toLowerCase();
  if (recipient) {
    await enqueueMail(tx, shopId, {
      contractId: id,
      template: "subscription_gift",
      key: "gift",
      recipient,
      data: { number },
    });
  }

  const gift =
    plan.gift && plan.gift.delivery === 1 && shopify.originOrder
      ? {
          orderGid: shopify.originOrder.id,
          variantId: plan.gift.variantId,
          quantity: plan.gift.quantity,
        }
      : null;
  return {
    status: "created",
    contractId: id,
    number,
    nextBillingAt: next?.toISOString() ?? null,
    warnings: prepared.warnings,
    gift,
  };
}
