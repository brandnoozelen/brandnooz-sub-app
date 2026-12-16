import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, withShop, type Database } from "./client.js";
import { runMigrations } from "./migrations.js";
import {
  findShopByDomain,
  markUninstalled,
  saveShopToken,
  withShopTokenLock,
} from "./queries/shops.js";
import { derivedKeyring } from "./secret-box.js";

/* Ablaufende Offline-Tokens (16.12.2026): speichern, lesen, Sperre, Deinstallation – als App-Rolle. */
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
const domain = `token-${randomUUID().slice(0, 8)}.myshopify.com`;

beforeAll(async () => {
  await runMigrations(owner);
});

afterAll(async () => {
  await app.$client.end();
  await owner.$client.end();
});

describe("Shop-Token", () => {
  it("speichert Access- und Refresh-Token verschlüsselt mit Ablaufzeiten", async () => {
    const expires = new Date("2027-01-01T10:00:00Z");
    const id = await saveShopToken(
      app,
      {
        domain,
        accessToken: "shpat_1",
        scopes: "read_products",
        refreshToken: "shprt_1",
        accessTokenExpiresAt: expires,
        refreshTokenExpiresAt: new Date("2027-04-01T10:00:00Z"),
      },
      keyring,
    );
    const record = await findShopByDomain(app, domain, keyring);
    expect(record).toMatchObject({
      id,
      accessToken: "shpat_1",
      refreshToken: "shprt_1",
      scopes: "read_products",
      accessTokenExpiresAt: expires,
    });
    // Leere Scopes beim Erneuern behalten die bisherigen
    await saveShopToken(app, { domain, accessToken: "shpat_2", scopes: "" }, keyring);
    expect(await findShopByDomain(app, domain, keyring)).toMatchObject({
      accessToken: "shpat_2",
      scopes: "read_products",
      refreshToken: null,
    });
  });

  it("Sperre je Shop: zweiter Zugriff wartet auf den ersten", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = withShopTokenLock(app, domain, async () => {
      order.push("erster drin");
      await gate;
      order.push("erster fertig");
    });
    await new Promise((r) => setTimeout(r, 50));
    const second = withShopTokenLock(app, domain, async () => {
      order.push("zweiter drin");
    });
    await new Promise((r) => setTimeout(r, 100));
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["erster drin", "erster fertig", "zweiter drin"]);
  });

  it("Deinstallation löscht beide Tokens", async () => {
    const id = await saveShopToken(
      app,
      { domain, accessToken: "shpat_3", scopes: "x", refreshToken: "shprt_3" },
      keyring,
    );
    await withShop(app, id, (tx) => markUninstalled(tx, id));
    expect(await findShopByDomain(app, domain, keyring)).toMatchObject({
      accessToken: null,
      refreshToken: null,
    });
  });
});
