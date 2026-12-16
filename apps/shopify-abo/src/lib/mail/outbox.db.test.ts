import { randomUUID } from "node:crypto";
import type { PlanTerms } from "@bnz-abo/core";
import {
  MAIL_SEND_JOB,
  MAX_MAIL_ATTEMPTS,
  createContract,
  createDb,
  enqueueMail,
  eq,
  jobs,
  mails,
  retryMail,
  runMigrations,
  saveMailTemplateText,
  saveShopToken,
  withShop,
  type Database,
} from "@bnz-abo/db";
import { derivedKeyring } from "@bnz-abo/db/secret-box";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sendPendingMails } from "./outbox";
import type { Mail } from "./smtp";

/* Mail-Ausgang (Entscheidung 55) gegen abo_test mit nachgebildetem SMTP-Versand. */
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
// Mails bekommen created_at von der Datenbank (jetzt) – Zeiten im Test daher relativ zu jetzt
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000 + 60_000);
const iso = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const shopInfo = { name: "brandnooz", url: "https://www.brandnooz.de" };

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

let shop = "";
let contractId = "";

beforeAll(async () => {
  await runMigrations(owner);
  shop = await saveShopToken(
    app,
    { domain: `mail-outbox-${run}.myshopify.com`, accessToken: "t", scopes: "" },
    keyring,
  );
  contractId = (
    await withShop(app, shop, (tx) =>
      createContract(
        tx,
        shop,
        {
          email: `kunde-${run}@brandnooz.de`,
          shopifyContractGid: `gid://shopify/SubscriptionContract/9${run.replace(/\D/g, "")}`,
          planId: null,
          terms,
          billingProvider: "shopify",
          billingFrom: "2027-01-01",
          startedAt: new Date("2027-04-17T10:00:00Z"),
          nextBillingAt: new Date("2027-05-21T04:00:00Z"),
          deliveries: 1,
          lines: [{ variantGid: "v", title: "Box", quantity: 1, basePrice: 1999 }],
          actor: "system",
        },
        keyring,
      ),
    )
  ).id;
});

afterAll(async () => {
  await owner.$client.end();
  await app.$client.end();
});

const mailsOf = () => withShop(app, shop, (tx) => tx.select().from(mails));
const mailByKey = async (key: string) => (await mailsOf()).find((m) => m.key === key)!;

function recorder(fail: (m: Mail) => boolean = () => false) {
  const sent: Mail[] = [];
  return {
    sent,
    send: async (m: Mail) => {
      if (fail(m)) throw new Error("SMTP 421 kaputt");
      sent.push(m);
    },
  };
}

const process_ = (send: (m: Mail) => Promise<void>, now = NOW) =>
  withShop(app, shop, (tx) => sendPendingMails(tx, { send, shop: shopInfo, now }));

describe("Mail-Ausgang", () => {
  it("neue Mail stößt den Versand-Job an, höchstens einer wartet", async () => {
    await withShop(app, shop, async (tx) => {
      await enqueueMail(tx, shop, {
        contractId,
        template: "subscription_welcome",
        key: "welcome",
        recipient: `kunde-${run}@brandnooz.de`,
        data: { number: 1, nextBillingAt: iso(20 * DAY) },
      });
      await enqueueMail(tx, shop, {
        contractId: null,
        template: "subscription_portal_link",
        key: `portal_link:${run}`,
        recipient: `kunde-${run}@brandnooz.de`,
        data: { token: "geheim", expiresAt: iso(30 * MIN) },
      });
    });
    const queued = await withShop(app, shop, (tx) =>
      tx.select().from(jobs).where(eq(jobs.type, MAIL_SEND_JOB)),
    );
    expect(queued.filter((j) => j.status === "queued")).toHaveLength(1);
  });

  it("verschickt mit eigenen Texten, vermerkt „sent“ und löscht den Anmelde-Token", async () => {
    await withShop(app, shop, (tx) =>
      saveMailTemplateText(tx, shop, "subscription_welcome", {
        subject: "Hallo von {shop}",
        heading: "",
        intro: "",
        outro: "",
      }),
    );
    const r = recorder();
    expect(await process_(r.send)).toEqual({
      sent: 2,
      skipped: 0,
      retry: 0,
      failed: 0,
      more: false,
    });
    expect(r.sent.map((m) => m.subject).sort()).toEqual([
      "Dein Link zu „Mein Abo“",
      "Hallo von brandnooz",
    ]);
    const link = r.sent.find((m) => m.subject.startsWith("Dein Link"))!;
    expect(link.html).toContain("https://www.brandnooz.de/apps/abo/anmelden?t=geheim");
    expect(link.fromName).toBe("brandnooz");
    const stored = await mailByKey(`portal_link:${run}`);
    expect(stored).toMatchObject({ status: "sent", error: null });
    expect(stored.sentAt).toEqual(NOW);
    expect(stored.data).not.toHaveProperty("token");
    // Nichts mehr offen: ein zweiter Lauf verschickt nichts doppelt
    expect((await process_(r.send)).sent).toBe(0);
  });

  it("überspringt veraltete Erinnerungen und Testadressen", async () => {
    await withShop(app, shop, async (tx) => {
      await enqueueMail(tx, shop, {
        contractId,
        template: "subscription_reminder",
        key: "reminder:2",
        recipient: `kunde-${run}@brandnooz.de`,
        data: { cycle: 2, amount: 1999, dueAt: iso(-DAY) },
      });
      await enqueueMail(tx, shop, {
        contractId,
        template: "subscription_paused",
        key: "paused:x",
        recipient: "test@example.com",
        data: { until: iso(30 * DAY), left: 1 },
      });
    });
    const r = recorder();
    expect(await process_(r.send)).toMatchObject({ sent: 0, skipped: 2 });
    expect(await mailByKey("reminder:2")).toMatchObject({
      status: "skipped",
      error: "Termin schon vorbei",
    });
    expect(await mailByKey("paused:x")).toMatchObject({
      status: "skipped",
      error: "Adresse gibt es nicht (Testdomain)",
    });
  });

  it("SMTP-Fehler: Versuch zählt, später erneut, nach dem letzten „failed“; Admin kann neu anstoßen", async () => {
    await withShop(app, shop, (tx) =>
      enqueueMail(tx, shop, {
        contractId,
        template: "subscription_changed",
        key: "changed:1",
        recipient: `kunde-${run}@brandnooz.de`,
        data: { change: "Termin verschoben" },
      }),
    );
    const broken = recorder(() => true);
    expect(await process_(broken.send)).toMatchObject({ retry: 1, more: false });
    let m = await mailByKey("changed:1");
    expect(m).toMatchObject({ status: "pending", attempts: 1, error: "SMTP 421 kaputt" });
    expect(m.nextAttemptAt).toEqual(new Date(NOW.getTime() + 5 * 60_000));
    // Vor dem nächsten Versuch passiert nichts
    expect((await process_(broken.send, new Date(NOW.getTime() + MIN))).retry).toBe(0);

    let now = NOW;
    for (let i = 2; i <= MAX_MAIL_ATTEMPTS; i++) {
      now = new Date(now.getTime() + 3 * 60 * MIN);
      await process_(broken.send, now);
    }
    m = await mailByKey("changed:1");
    expect(m).toMatchObject({ status: "failed", attempts: MAX_MAIL_ATTEMPTS, nextAttemptAt: null });

    expect(await withShop(app, shop, (tx) => retryMail(tx, m.id))).toBe(true);
    const r = recorder();
    expect((await process_(r.send, now)).sent).toBe(1);
    expect(await mailByKey("changed:1")).toMatchObject({ status: "sent", attempts: 0 });
  });
});
