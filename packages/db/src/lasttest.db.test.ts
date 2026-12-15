import { randomUUID } from "node:crypto";
import { reconcile, type PlanTerms } from "@bnz-abo/core";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop, type Database } from "./client.js";
import { runMigrations } from "./migrations.js";
import { reconcileSnapshot } from "./queries/reconcile.js";
import { CHARGE_JOB, planRenewals } from "./queries/renewals.js";
import { saveShopToken } from "./queries/shops.js";
import { billingCycles, contractLines, contracts, jobs, mails } from "./schema/index.js";
import { derivedKeyring } from "./secret-box.js";

/*
 * Lasttest A10 (Konzept: 8.000 Abbuchungen an einem 21.): Planer und Abgleich mit LASTTEST_ABOS
 * Abos (Vorgabe 8.000) gegen abo_test. Läuft nur mit LASTTEST=1, nicht in `pnpm test:db`:
 *   LASTTEST=1 VITEST_DB=1 pnpm --filter @bnz-abo/db exec vitest run src/lasttest.db.test.ts
 * Gemessen wird die Datenbankseite (Zyklen anlegen, Erinnerungen, Abbuchungen einreihen, Nachfrage
 * hängender Abbuchungen, Abgleich). Shopify und die Anbieter misst docs/betrieb/LASTTEST.md.
 */
const N = Number(process.env.LASTTEST_ABOS ?? 8000);
const LIMIT_MS = Number(process.env.LASTTEST_LIMIT_MS ?? 120_000);

const owner = createDb(
  process.env.TEST_MIGRATION_DATABASE_URL ??
    "postgres://abo_owner:abo_owner@localhost:5432/abo_test",
  { max: 1 },
);
const app: Database = createDb(
  process.env.TEST_DATABASE_URL ?? "postgres://abo_app:abo_app@localhost:5432/abo_test",
  { max: 4 },
);
const keyring = derivedKeyring("test");
const run = randomUUID().slice(0, 8);

const terms: PlanTerms = {
  name: "Monatlich",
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
  prepaid: null,
};

const DUE = new Date("2027-03-21T05:00:00Z");
const at = (ms: number) => new Date(DUE.getTime() + ms);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
let shop = "";

const timings: Record<string, number> = {};
async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await fn();
  timings[name] = Math.round(performance.now() - start);
  return result;
}

describe.skipIf(!process.env.LASTTEST)(`Lasttest mit ${N} Abos`, () => {
  beforeAll(async () => {
    await runMigrations(owner);
    shop = await saveShopToken(
      app,
      { domain: `lasttest-${run}.myshopify.com`, accessToken: "t", scopes: "" },
      keyring,
    );
    await timed("anlegen", () =>
      withShop(app, shop, async (tx) => {
        // Mischung wie bei Brandnooz: zwei Drittel Weg A (Shopify), Rest GoCardless und Adyen
        const provider = (i: number) =>
          i % 3 === 0 ? (i % 2 === 0 ? "gocardless" : "adyen") : "shopify";
        for (let from = 0; from < N; from += 1000) {
          const rows = Array.from({ length: Math.min(1000, N - from) }, (_, k) => {
            const i = from + k;
            return {
              id: randomUUID(),
              shopId: shop,
              number: i + 1,
              shopifyContractGid: `gid://shopify/SubscriptionContract/${run}${i}`,
              email: `last${i}@example.com`,
              terms,
              billingProvider: provider(i) as "shopify" | "gocardless" | "adyen",
              paymentRefEncrypted: provider(i) === "shopify" ? null : "x",
              billingFrom: "2027-01-01",
              startedAt: new Date("2026-10-21T05:00:00Z"),
              nextBillingAt: DUE,
              deliveries: 5,
            };
          });
          await tx.insert(contracts).values(rows);
          await tx.insert(contractLines).values(
            rows.map((r) => ({
              shopId: shop,
              contractId: r.id,
              variantGid: "gid://shopify/ProductVariant/1",
              title: "Box",
              quantity: 1,
              basePrice: 1990,
            })),
          );
        }
      }),
    );
  }, 600_000);

  afterAll(async () => {
    console.log(`[lasttest] ${N} Abos, Millisekunden:`, timings);
    await app.$client.end();
    await owner.$client.end();
  });

  it("Planer am 14.: Zyklen anlegen und Erinnerungen", async () => {
    // In Blöcken zu PLANNER_BATCH, je Block eine Transaktion (wie der Worker mit „more“)
    let created = 0;
    let reminders = 0;
    let longest = 0;
    await timed("planer_14", async () => {
      for (let i = 0; i < 100; i++) {
        const start = performance.now();
        const r = await withShop(app, shop, (tx) => planRenewals(tx, shop, at(-7 * DAY)));
        longest = Math.max(longest, performance.now() - start);
        created += r.created;
        reminders += r.reminders;
        if (!r.more) break;
      }
    });
    timings.planer_14_block_max = Math.round(longest);
    expect(created).toBe(N);
    expect(reminders).toBe(N);
    expect(timings.planer_14).toBeLessThan(LIMIT_MS);
  }, 600_000);

  it("Planer am 21.: alle Abbuchungen einreihen (GoCardless schon mit Vorlauf)", async () => {
    const early = await timed("planer_sepa", () =>
      withShop(app, shop, (tx) => planRenewals(tx, shop, at(-6 * DAY))),
    );
    const r = await timed("planer_21", () =>
      withShop(app, shop, (tx) => planRenewals(tx, shop, at(10 * 60 * 1000))),
    );
    expect(early.charges.length + r.charges.length).toBe(N);
    const queued = await withShop(app, shop, (tx) =>
      tx
        .select({ n: sql<number>`count(*)::int` })
        .from(jobs)
        .where(and(eq(jobs.type, CHARGE_JOB), eq(jobs.status, "queued"))),
    );
    expect(queued[0]!.n).toBe(N);
    expect(timings.planer_21).toBeLessThan(LIMIT_MS);
  }, 600_000);

  it("Planer drei Stunden später, alle Abbuchungen noch in der Warteschlange", async () => {
    // Worker hängt hinterher: Die Nachfrage hängender Abbuchungen darf nicht quadratisch werden
    await withShop(app, shop, (tx) =>
      tx
        .update(billingCycles)
        .set({ updatedAt: at(-1 * HOUR) })
        .where(eq(billingCycles.status, "charging")),
    );
    const r = await timed("planer_stale", () =>
      withShop(app, shop, (tx) => planRenewals(tx, shop, at(3 * HOUR))),
    );
    expect(r.stale).toHaveLength(0);
    expect(timings.planer_stale).toBeLessThan(LIMIT_MS);
  }, 600_000);

  it("Abgleich über alle Abos", async () => {
    const findings = await timed("abgleich", () =>
      withShop(app, shop, async (tx) => {
        const snap = await reconcileSnapshot(tx, shop, at(2 * DAY));
        return reconcile({
          now: at(2 * DAY),
          contracts: snap.contracts,
          cycles: snap.cycles,
          shopify: snap.contracts.map((c) => ({
            gid: c.shopifyContractGid!,
            status: "ACTIVE",
            nextBillingDate: null,
          })),
          orders: [],
          payments: { gocardless: [] },
          paymentsSince: "2027-03-13",
          paymentOkTag: snap.paymentOkTag,
          unpaidAfterDays: snap.unpaidAfterDays,
        });
      }),
    );
    // Alle Abbuchungen laufen noch: Karte/Weg A nach zwei Tagen „hängt“, SEPA noch nicht
    expect(findings.every((f) => f.code === "zahlung_haengt")).toBe(true);
    expect(timings.abgleich).toBeLessThan(LIMIT_MS);
    const reminders = await withShop(app, shop, (tx) =>
      tx
        .select({ n: sql<number>`count(*)::int` })
        .from(mails)
        .where(eq(mails.template, "subscription_reminder")),
    );
    expect(reminders[0]!.n).toBe(N);
  }, 600_000);
});
