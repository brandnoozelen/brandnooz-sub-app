import {
  ORDER_CHECK_DAYS,
  addDays,
  berlinDay,
  reconcile,
  type ProviderPayment,
  type ShopifyContractState,
  type ShopifyOrderState,
} from "@bnz-abo/core";
import {
  reconcileSnapshot,
  saveReconcileRun,
  type BillingProvider,
  type ReconcileChecked,
  type Tx,
} from "@bnz-abo/db";
import { z } from "zod";
import type { Provider } from "../billing/providers/types";
import type { AdminClient } from "../shopify/admin-api";

/*
 * Täglicher Abgleich (A10, Konzept §5/§6): App ↔ Shopify (Verträge, Bestellungen der letzten Tage)
 * ↔ Adyen/GoCardless/PayPal. Liest nur und meldet; Korrekturen macht ein Mensch (Entscheidung 49).
 * Eine nicht erreichbare Quelle bricht den Lauf nicht ab, sie steht als Hinweis im Lauf.
 */

export const RECONCILE_JOB = "reconcile";
/** Lauf von Hand (Knopf) – eigener Typ, damit er den Morgenlauf nicht verschiebt */
export const RECONCILE_MANUAL_JOB = "reconcile_manual";
/** Der Worker reiht den Lauf ab dieser Stunde (Berliner Zeit) ein … */
export const RECONCILE_HOUR = 6;
/** … und höchstens einmal in diesem Abstand – also einmal am Morgen */
export const RECONCILE_EVERY_MINUTES = 20 * 60;
/** So weit zurück werden Zahlungen beim Anbieter abgefragt */
export const PAYMENT_LOOKBACK_DAYS = 10;

export const reconcilePayload = z.object({
  kind: z.enum(["daily", "manual"]).default("daily"),
});

type ExternalProvider = Exclude<BillingProvider, "shopify">;

const PROVIDER_LABEL: Record<ExternalProvider, string> = {
  adyen: "Adyen",
  gocardless: "GoCardless",
  paypal_direct: "PayPal",
};

const CONTRACTS = /* GraphQL */ `
  query AboReconcileContracts($after: String) {
    subscriptionContracts(first: 250, after: $after) {
      nodes {
        id
        status
        nextBillingDate
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

/** Alle Verträge dieser App in Shopify (250 je Seite; 8.000 Abos ≈ 32 Abfragen) */
export async function fetchShopifyContracts(admin: AdminClient): Promise<ShopifyContractState[]> {
  const out: ShopifyContractState[] = [];
  let after: string | null = null;
  for (let page = 0; page < 400; page++) {
    const r: {
      subscriptionContracts: {
        nodes: { id: string; status: string; nextBillingDate: string | null }[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    } = await admin.graphql(CONTRACTS, { after });
    for (const n of r.subscriptionContracts.nodes)
      out.push({ gid: n.id, status: n.status, nextBillingDate: n.nextBillingDate });
    if (!r.subscriptionContracts.pageInfo.hasNextPage) break;
    after = r.subscriptionContracts.pageInfo.endCursor;
  }
  return out;
}

const ORDERS = /* GraphQL */ `
  query AboReconcileOrders($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Order {
        id
        displayFinancialStatus
        tags
        cancelledAt
      }
    }
  }
`;

/** Bestellungen nach ID, 250 je Abfrage */
export async function fetchOrders(
  admin: AdminClient,
  gids: string[],
): Promise<ShopifyOrderState[]> {
  const out: ShopifyOrderState[] = [];
  for (let i = 0; i < gids.length; i += 250) {
    const r = await admin.graphql<{
      nodes: ({
        id: string;
        displayFinancialStatus: string | null;
        tags: string[];
        cancelledAt: string | null;
      } | null)[];
    }>(ORDERS, { ids: gids.slice(i, i + 250) });
    for (const n of r.nodes)
      if (n?.id)
        out.push({
          gid: n.id,
          financialStatus: n.displayFinancialStatus,
          tags: n.tags,
          cancelled: n.cancelledAt !== null,
        });
  }
  return out;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Ein Lauf: laden, vergleichen, speichern (und beim täglichen Lauf ggf. Mail an alertEmail) */
export async function runReconcile(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  job: z.infer<typeof reconcilePayload>,
  providerFor: (kind: ExternalProvider) => Promise<Provider>,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const snap = await reconcileSnapshot(tx, shopId, now);
  const notes: string[] = [];

  let shopify: ShopifyContractState[] | null = null;
  try {
    shopify = await fetchShopifyContracts(admin);
  } catch (error) {
    notes.push(`Shopify-Verträge nicht abgefragt: ${message(error)}`);
  }

  const orderSince = now.getTime() - ORDER_CHECK_DAYS * 24 * 60 * 60 * 1000;
  const orderGids = [
    ...new Set(
      snap.cycles.flatMap((c) =>
        c.status === "paid" && c.shopifyOrderGid && c.paidAt && c.paidAt.getTime() >= orderSince
          ? [c.shopifyOrderGid]
          : [],
      ),
    ),
  ];
  let orders: ShopifyOrderState[] | null = null;
  try {
    orders = await fetchOrders(admin, orderGids);
  } catch (error) {
    notes.push(`Shopify-Bestellungen nicht abgefragt: ${message(error)}`);
  }

  const since = addDays(berlinDay(now), -PAYMENT_LOOKBACK_DAYS);
  const providerOf = new Map(snap.contracts.map((c) => [c.id, c.billingProvider]));
  const used = [
    ...new Set(snap.contracts.map((c) => c.billingProvider).filter((p) => p !== "shopify")),
  ] as ExternalProvider[];
  const payments: Partial<Record<ExternalProvider, ProviderPayment[] | null>> = {};
  for (const kind of used) {
    try {
      const provider = await providerFor(kind);
      const paymentIds = snap.cycles.flatMap((c) =>
        providerOf.get(c.contractId) === kind && c.providerPaymentId && berlinDay(c.dueAt) >= since
          ? [c.providerPaymentId]
          : [],
      );
      payments[kind] = await provider.lookupPayments({ since, paymentIds });
      if (payments[kind] === null)
        notes.push(
          `${PROVIDER_LABEL[kind]}: keine Abfrage möglich, nur hängende Abbuchungen geprüft.`,
        );
    } catch (error) {
      payments[kind] = null;
      notes.push(`${PROVIDER_LABEL[kind]} nicht abgefragt: ${message(error)}`);
    }
  }

  const findings = reconcile({
    now,
    contracts: snap.contracts,
    cycles: snap.cycles,
    shopify,
    orders,
    payments,
    paymentsSince: since,
    paymentOkTag: snap.paymentOkTag,
    unpaidAfterDays: snap.unpaidAfterDays,
  });
  const checked: ReconcileChecked = {
    contracts: snap.contracts.length,
    cycles: snap.cycles.length,
    shopify: shopify?.length ?? null,
    orders: orders?.length ?? null,
    payments: Object.fromEntries(
      Object.entries(payments).map(([k, v]) => [k, v ? v.length : null]),
    ),
    notes,
  };
  const saved = await saveReconcileRun(tx, shopId, {
    kind: job.kind,
    checked,
    findings,
    // Ohne Shopify ist der Lauf nur halb: als Fehler markieren, damit es auffällt
    error: shopify === null ? notes[0] : null,
    alertEmail: snap.alertEmail,
    now,
  });
  return {
    runId: saved.runId,
    findings: findings.length,
    errors: findings.filter((f) => f.level === "fehler").length,
    mailed: saved.mailed,
    notes: notes.length,
  };
}

/** Berliner Stunde (0–23) – der tägliche Lauf startet ab RECONCILE_HOUR */
export function berlinHour(now: Date): number {
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    hour: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(now)
    .find((p) => p.type === "hour")?.value;
  return Number(hour);
}
