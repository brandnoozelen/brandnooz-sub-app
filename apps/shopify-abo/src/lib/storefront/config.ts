import { addDays, berlinDay } from "@bnz-abo/core";
import { enqueueJob, listEditions, listPlans, type Tx } from "@bnz-abo/db";
import type { AdminClient } from "../shopify/admin-api";

/*
 * Daten für den Produkt-Block (Theme-App-Extension). Der Block kann die App-Datenbank nicht lesen;
 * die App legt deshalb Ausgaben und Plan-Merkmale als App-Metafeld ab (Liquid:
 * `app.metafields.abo.config.value`). Aktualisiert nach jedem Plan-Sync und jeder Ausgaben-Änderung.
 */

export const STOREFRONT_CONFIG_JOB = "storefront_config";
export const METAFIELD = { namespace: "abo", key: "config" } as const;

export interface StorefrontConfig {
  /** Ausgaben, deren Verkaufsfenster noch nicht vorbei ist; der Block filtert nach dem heutigen Tag */
  editions: {
    month: string;
    title: string;
    saleFrom: string;
    saleUntil: string;
    deliveryNote: string;
  }[];
  /** Je Selling Plan (numerische ID wie in Liquid `selling_plan.id`) */
  plans: Record<string, { gift: boolean; editions: boolean }>;
}

const numericId = (gid: string) => gid.split("/").pop() ?? gid;

export async function buildStorefrontConfig(tx: Tx, now = new Date()): Promise<StorefrontConfig> {
  // Einen Tag Puffer: Seiten aus dem Cache zeigen die Ausgabe von gestern nicht mehr an
  const from = addDays(berlinDay(now), -1);
  const [editions, plans] = await Promise.all([listEditions(tx), listPlans(tx)]);
  return {
    editions: editions
      .filter((e) => e.saleUntil >= from)
      .map(({ month, title, saleFrom, saleUntil, deliveryNote }) => ({
        month,
        title,
        saleFrom,
        saleUntil,
        deliveryNote,
      })),
    plans: Object.fromEntries(
      plans
        .filter((p) => p.shopifyPlanGid)
        .map((p) => [numericId(p.shopifyPlanGid!), { gift: p.isGift, editions: p.fixed !== null }]),
    ),
  };
}

export function enqueueStorefrontConfig(tx: Tx, shopId: string): Promise<string> {
  return enqueueJob(tx, { shopId, type: STOREFRONT_CONFIG_JOB, payload: {} });
}

const INSTALLATION = /* GraphQL */ `
  {
    currentAppInstallation {
      id
    }
  }
`;

const SET = /* GraphQL */ `
  mutation AboStorefrontConfig($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      userErrors {
        message
      }
    }
  }
`;

export async function publishStorefrontConfig(
  admin: AdminClient,
  config: StorefrontConfig,
): Promise<void> {
  const { currentAppInstallation } = await admin.graphql<{
    currentAppInstallation: { id: string };
  }>(INSTALLATION);
  const r = await admin.graphql<{ metafieldsSet: { userErrors: { message: string }[] } }>(SET, {
    metafields: [
      {
        ownerId: currentAppInstallation.id,
        ...METAFIELD,
        type: "json",
        value: JSON.stringify(config),
      },
    ],
  });
  const errors = r.metafieldsSet.userErrors;
  if (errors.length > 0) throw new Error(`Metafeld: ${errors.map((e) => e.message).join("; ")}`);
}
