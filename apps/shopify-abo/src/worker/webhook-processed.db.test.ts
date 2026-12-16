import { randomUUID } from "node:crypto";
import {
  createDb,
  eq,
  recordWebhook,
  runMigrations,
  saveShopToken,
  webhookEvents,
  withShop,
  type ClaimedJob,
  type Database,
} from "@bnz-abo/db";
import { derivedKeyring } from "@bnz-abo/db/secret-box";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Handler } from "./handlers";
import { markingProcessed } from "./webhook-processed";

/* Webhook-Jobs vermerken die Zustellung als verarbeitet – nur wenn der Job gelingt. */
const owner = createDb(
  process.env.TEST_MIGRATION_DATABASE_URL ??
    "postgres://abo_owner:abo_owner@localhost:5432/abo_test",
  { max: 1 },
);
const app: Database = createDb(
  process.env.TEST_DATABASE_URL ?? "postgres://abo_app:abo_app@localhost:5432/abo_test",
  { max: 2 },
);
const run = randomUUID().slice(0, 8);
let shop = "";

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `processed-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    derivedKeyring("test"),
  );
});

afterAll(async () => {
  await owner.$client.end();
  await app.$client.end();
});

async function processedAt(id: string) {
  const [row] = await withShop(app, shop, (tx) =>
    tx.select().from(webhookEvents).where(eq(webhookEvents.id, id)),
  );
  return row?.processedAt ?? null;
}

function job(webhookId: string | undefined): ClaimedJob {
  return { id: randomUUID(), shopId: shop, type: "webhook", payload: { webhookId }, attempts: 1 };
}

describe("markingProcessed", () => {
  it("vermerkt den Webhook nach erfolgreichem Job", async () => {
    const id = `ok-${run}`;
    await withShop(app, shop, (tx) =>
      recordWebhook(tx, { id, shopId: shop, topic: "orders/paid" }),
    );
    expect(await processedAt(id)).toBeNull();
    const handler = markingProcessed(async () => ({ result: { done: true } }));
    const out = await withShop(app, shop, (tx) => handler(job(id), tx));
    expect(out).toEqual({ result: { done: true } });
    expect(await processedAt(id)).toBeInstanceOf(Date);
  });

  it("lässt processed_at leer, wenn der Job fehlschlägt", async () => {
    const id = `fail-${run}`;
    await withShop(app, shop, (tx) =>
      recordWebhook(tx, { id, shopId: shop, topic: "orders/paid" }),
    );
    const failing: Handler = async () => {
      throw new Error("kaputt");
    };
    await expect(
      withShop(app, shop, (tx) => markingProcessed(failing)(job(id), tx)),
    ).rejects.toThrow("kaputt");
    expect(await processedAt(id)).toBeNull();
  });

  it("ohne webhookId im Payload (ältere Jobs) nichts vermerken", async () => {
    const handler = markingProcessed(async () => ({}));
    await expect(withShop(app, shop, (tx) => handler(job(undefined), tx))).resolves.toEqual({});
  });
});
