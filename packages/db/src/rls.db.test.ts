import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop } from "./client.js";
import { runMigrations } from "./migrations.js";
import { claimJob, completeJob, enqueueJob, failJob } from "./queries/jobs.js";
import {
  findShopByDomain,
  findShopIdByDomain,
  markUninstalled,
  saveShopToken,
} from "./queries/shops.js";
import { recordWebhook } from "./queries/webhooks.js";
import { jobs, shops } from "./schema/index.js";
import { derivedKeyring } from "./secret-box.js";

/*
 * Trennung zweier Shops. Läuft gegen abo_test (scripts/db-local-setup.sh):
 * Migration als Besitzer, alle Abfragen danach als App-Rolle – genau wie im Betrieb.
 */
const OWNER_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ??
  "postgres://abo_owner:abo_owner@localhost:5432/abo_test";
const APP_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://abo_app:abo_app@localhost:5432/abo_test";

const owner = createDb(OWNER_URL, { max: 1 });
const app = createDb(APP_URL, { max: 4 });
const keyring = derivedKeyring("test");
const run = randomUUID().slice(0, 8);
const domainA = `a-${run}.myshopify.com`;
const domainB = `b-${run}.myshopify.com`;
const jobType = `test-${run}`;
let shopA = "";
let shopB = "";

beforeAll(async () => {
  await runMigrations(owner);
  shopA = await saveShopToken(
    app,
    { domain: domainA, accessToken: "tok-a", scopes: "read_products" },
    keyring,
  );
  shopB = await saveShopToken(
    app,
    { domain: domainB, accessToken: "tok-b", scopes: "read_products" },
    keyring,
  );
});

afterAll(async () => {
  await owner.$client.end();
  await app.$client.end();
});

describe("RLS je Shop", () => {
  it("jede Tabelle mit shop_id (und shops) hat RLS und eine Policy", async () => {
    const rows = await owner.execute<{ table_name: string; rls: boolean; policies: number }>(sql`
      select c.relname as table_name, c.relrowsecurity as rls,
             (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and (c.relname = 'shops' or exists (
          select 1 from information_schema.columns col
          where col.table_schema = 'public' and col.table_name = c.relname and col.column_name = 'shop_id'))`);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const r of rows) {
      expect({ table: r.table_name, rls: r.rls, hasPolicy: r.policies > 0 }).toEqual({
        table: r.table_name,
        rls: true,
        hasPolicy: true,
      });
    }
  });

  it("die App-Rolle ist kein Besitzer und umgeht RLS nicht", async () => {
    const [r] = await app.execute<{ super: boolean; bypass: boolean }>(
      sql`select rolsuper as super, rolbypassrls as bypass from pg_roles where rolname = current_user`,
    );
    expect(r).toEqual({ super: false, bypass: false });
  });

  it("ohne Kontext sieht die App nichts", async () => {
    expect(await app.select().from(shops)).toEqual([]);
    expect(await app.select().from(jobs)).toEqual([]);
  });

  it("im Kontext nur den eigenen Shop", async () => {
    const seen = await withShop(app, shopA, (tx) => tx.select({ id: shops.id }).from(shops));
    expect(seen).toEqual([{ id: shopA }]);
  });

  it("schreiben in einen fremden Shop scheitert", async () => {
    await expect(
      withShop(app, shopA, (tx) => enqueueJob(tx, { shopId: shopB, type: jobType })),
    ).rejects.toThrow();
  });

  it("Token liegt verschlüsselt und wird über die Domain gefunden", async () => {
    const [raw] = await owner.execute<{ t: string }>(
      sql`select access_token_encrypted as t from shops where id = ${shopA}`,
    );
    expect(raw!.t).toMatch(/^v1:dev:/);
    const found = await findShopByDomain(app, domainA, keyring);
    expect(found).toMatchObject({ id: shopA, accessToken: "tok-a", uninstalledAt: null });
    expect(await findShopByDomain(app, `x-${run}.myshopify.com`, keyring)).toBeNull();
    // ohne Entschlüsseln – klappt auch mit fremdem Schlüssel
    expect(await findShopIdByDomain(app, domainA)).toEqual({ id: shopA, uninstalledAt: null });
    await expect(findShopByDomain(app, domainA, derivedKeyring("anders"))).rejects.toThrow();
  });

  it("Deinstallation löscht das Token, Neuinstallation hebt sie auf", async () => {
    await withShop(app, shopB, (tx) => markUninstalled(tx, shopB));
    const gone = await findShopByDomain(app, domainB, keyring);
    expect(gone?.accessToken).toBeNull();
    expect(gone?.uninstalledAt).toBeInstanceOf(Date);
    const again = await saveShopToken(
      app,
      { domain: domainB, accessToken: "tok-b2", scopes: "x" },
      keyring,
    );
    expect(again).toBe(shopB);
    expect(await findShopByDomain(app, domainB, keyring)).toMatchObject({
      accessToken: "tok-b2",
      uninstalledAt: null,
    });
  });
});

describe("Webhooks", () => {
  it("dieselbe Webhook-Id wird nur einmal verarbeitet", async () => {
    const id = `wh-${run}`;
    const first = await withShop(app, shopA, (tx) =>
      recordWebhook(tx, { id, shopId: shopA, topic: "orders/create" }),
    );
    const second = await withShop(app, shopA, (tx) =>
      recordWebhook(tx, { id, shopId: shopA, topic: "orders/create" }),
    );
    expect([first, second]).toEqual([true, false]);
  });
});

describe("Jobs", () => {
  it("claim über Shop-Grenzen, Wiederholung mit Abstand, Abschluss", async () => {
    const id = await withShop(app, shopB, (tx) =>
      enqueueJob(tx, { shopId: shopB, type: jobType, payload: { n: 1 } }),
    );
    const claimed = await claimJob(app, [jobType]);
    expect(claimed).toMatchObject({ id, shopId: shopB, payload: { n: 1 }, attempts: 1 });
    expect(await claimJob(app, [jobType])).toBeNull();

    const outcome = await withShop(app, shopB, (tx) => failJob(tx, claimed!, "Shopify 503"));
    expect(outcome).toBe("retry");
    expect(await claimJob(app, [jobType])).toBeNull(); // run_after liegt in der Zukunft

    await owner.execute(sql`update jobs set run_after = now() where id = ${id}`);
    const again = await claimJob(app, [jobType]);
    expect(again?.attempts).toBe(2);
    await withShop(app, shopB, (tx) => completeJob(tx, id, { ok: true }));
    const [row] = await owner.execute<{ status: string }>(
      sql`select status from jobs where id = ${id}`,
    );
    expect(row!.status).toBe("done");
  });
});
