import { describe, expect, it } from "vitest";
import {
  compareDryRun,
  readLegacyCharges,
  reconcile,
  summarizeFindings,
  type ReconcileContract,
  type ReconcileCycle,
  type ReconcileInput,
} from "./reconcile-rules.js";

const now = new Date("2027-01-23T08:00:00Z");
const day = (d: string, time = "05:00:00Z") => new Date(`${d}T${time}`);

const contract = (over: Partial<ReconcileContract> = {}): ReconcileContract => ({
  id: "c1",
  number: 1,
  status: "active",
  billingProvider: "shopify",
  billingFrom: "2027-01-21",
  nextBillingAt: day("2027-02-21"),
  shopifyContractGid: "gid://shopify/SubscriptionContract/1",
  ...over,
});

const cycle = (over: Partial<ReconcileCycle> = {}): ReconcileCycle => ({
  contractId: "c1",
  cycle: 2,
  status: "paid",
  dueAt: day("2027-01-21"),
  amount: 1990,
  providerPaymentId: null,
  shopifyOrderGid: "gid://shopify/Order/9",
  paidAt: day("2027-01-21"),
  orderSyncedAt: day("2027-01-21"),
  chargedBackAt: null,
  ...over,
});

const input = (over: Partial<ReconcileInput> = {}): ReconcileInput => ({
  now,
  contracts: [contract()],
  cycles: [cycle()],
  shopify: [
    {
      gid: "gid://shopify/SubscriptionContract/1",
      status: "ACTIVE",
      nextBillingDate: "2027-02-21T05:00:00Z",
    },
  ],
  orders: [
    {
      gid: "gid://shopify/Order/9",
      financialStatus: "PAID",
      tags: ["payment-ok"],
      cancelled: false,
    },
  ],
  payments: {},
  paymentsSince: "2027-01-13",
  paymentOkTag: "payment-ok",
  unpaidAfterDays: 10,
  ...over,
});

const codes = (i: ReconcileInput) => reconcile(i).map((f) => f.code);

describe("reconcile", () => {
  it("alles stimmt: keine Meldung", () => {
    expect(reconcile(input())).toEqual([]);
  });

  it("Regel 2: Abbuchung vor dem Stichtag bzw. ohne Stichtag ist ein Fehler", () => {
    expect(codes(input({ contracts: [contract({ billingFrom: "2027-02-21" })] }))).toContain(
      "abbuchung_vor_stichtag",
    );
    const f = reconcile(input({ contracts: [contract({ billingFrom: null })] }));
    expect(f[0]).toMatchObject({ code: "abbuchung_vor_stichtag", level: "fehler", number: 1 });
  });

  it("Erstbestellung (Lieferung 1) zählt nicht als Abbuchung der App", () => {
    expect(
      codes(input({ contracts: [contract({ billingFrom: null })], cycles: [cycle({ cycle: 1 })] })),
    ).not.toContain("abbuchung_vor_stichtag");
  });

  it("hängende Abbuchung: Karte nach 12 Stunden, SEPA erst nach 8 Tagen", () => {
    const charging = cycle({ status: "charging", paidAt: null, dueAt: day("2027-01-21") });
    expect(codes(input({ cycles: [charging] }))).toContain("zahlung_haengt");
    expect(
      codes(
        input({
          contracts: [contract({ billingProvider: "gocardless" })],
          cycles: [charging],
          shopify: null,
        }),
      ),
    ).not.toContain("zahlung_haengt");
  });

  it("überfälliger Zyklus und verstrichener Termin ohne Zyklus", () => {
    expect(
      codes(input({ cycles: [cycle({ status: "scheduled", dueAt: day("2027-01-21") })] })),
    ).toContain("zyklus_ueberfaellig");
    expect(
      codes(
        input({
          contracts: [contract({ nextBillingAt: day("2027-01-21") })],
          cycles: [],
          shopify: null,
        }),
      ),
    ).toEqual(["termin_ueberfaellig"]);
    expect(
      codes(input({ contracts: [contract({ nextBillingAt: null })], cycles: [], shopify: null })),
    ).toEqual(["kein_termin"]);
  });

  it("vor dem Stichtag (importiert) ist ein verstrichener Termin kein Thema", () => {
    expect(
      reconcile(
        input({
          contracts: [contract({ billingFrom: null, nextBillingAt: day("2027-01-21") })],
          cycles: [],
          shopify: null,
        }),
      ),
    ).toEqual([]);
  });

  it("doppelt bezahlt am selben Tag", () => {
    expect(codes(input({ cycles: [cycle(), cycle({ cycle: 3 })] }))).toContain("doppelt_bezahlt");
  });

  it("Weg B: bezahlt ohne Bestellung, unbezahlte Bestellung nach n Tagen", () => {
    const b = contract({ billingProvider: "adyen" });
    expect(
      codes(input({ contracts: [b], cycles: [cycle({ orderSyncedAt: null })], orders: null })),
    ).toContain("bezahlt_ohne_bestellung");
    expect(
      codes(
        input({
          contracts: [b],
          cycles: [cycle({ status: "failed", dueAt: day("2027-01-05"), paidAt: null })],
          orders: null,
          shopify: null,
        }),
      ),
    ).toEqual(["bestellung_unbezahlt"]);
  });

  it("Shopify: fehlender Vertrag, abweichender Status und Termin, unbekannter Vertrag", () => {
    expect(codes(input({ shopify: [] }))).toEqual(["shopify_vertrag_fehlt"]);
    expect(
      codes(
        input({
          shopify: [
            {
              gid: "gid://shopify/SubscriptionContract/1",
              status: "PAUSED",
              nextBillingDate: null,
            },
          ],
        }),
      ),
    ).toEqual(["shopify_status"]);
    const f = reconcile(
      input({
        shopify: [
          {
            gid: "gid://shopify/SubscriptionContract/1",
            status: "ACTIVE",
            nextBillingDate: "2027-02-22T05:00:00Z",
          },
          { gid: "gid://shopify/SubscriptionContract/2", status: "ACTIVE", nextBillingDate: null },
        ],
      }),
    );
    expect(f.map((x) => x.code).sort()).toEqual(["shopify_termin", "shopify_vertrag_unbekannt"]);
    expect(f.find((x) => x.code === "shopify_termin")?.message).toBe(
      "App: 21.02.2027, Shopify: 22.02.2027.",
    );
  });

  it("Bestellung bezahlt, aber ohne payment-ok bzw. in Shopify offen", () => {
    expect(
      codes(
        input({
          orders: [
            { gid: "gid://shopify/Order/9", financialStatus: "PAID", tags: [], cancelled: false },
          ],
        }),
      ),
    ).toEqual(["bestellung_ohne_payment_ok"]);
    expect(
      codes(
        input({
          orders: [
            {
              gid: "gid://shopify/Order/9",
              financialStatus: "PENDING",
              tags: [],
              cancelled: false,
            },
          ],
        }),
      ),
    ).toEqual(["bestellung_nicht_bezahlt"]);
  });

  it("Anbieter: Status, Betrag, Rücklastschrift, fehlende und fremde Zahlungen", () => {
    const gc = contract({ billingProvider: "gocardless" });
    const paid = cycle({ providerPaymentId: "PM1" });
    const run = (payments: ReconcileInput["payments"], cycles = [paid]) =>
      codes(input({ contracts: [gc], cycles, payments, shopify: null, orders: null }));
    expect(
      run({ gocardless: [{ paymentId: "PM1", key: "c1:2:1", status: "paid", amount: 1990 }] }),
    ).toEqual([]);
    expect(
      run({ gocardless: [{ paymentId: "PM1", key: null, status: "failed", amount: null }] }),
    ).toEqual(["anbieter_fehlgeschlagen"]);
    expect(
      run({ gocardless: [{ paymentId: "PM1", key: null, status: "chargeback", amount: 1990 }] }),
    ).toEqual(["anbieter_ruecklastschrift"]);
    expect(
      run({ gocardless: [{ paymentId: "PM1", key: null, status: "paid", amount: 2990 }] }),
    ).toEqual(["anbieter_betrag"]);
    expect(run({ gocardless: [] })).toEqual(["anbieter_fehlt"]);
    // Zahlung der App ohne Zyklus; die der Altplattform (ohne Schlüssel) wird nicht gemeldet
    expect(
      run({
        gocardless: [
          { paymentId: "PM1", key: "c1:2:1", status: "paid", amount: 1990 },
          { paymentId: "PM2", key: "c1:3:1", status: "pending", amount: 1990 },
          { paymentId: "PM3", key: null, status: "paid", amount: 1990 },
        ],
      }),
    ).toEqual(["anbieter_unbekannt"]);
    // Laufende Abbuchung ohne gespeicherte Zahlungs-ID: über den Schlüssel gefunden
    expect(
      run({ gocardless: [{ paymentId: "PM9", key: "c1:2:1", status: "paid", amount: 1990 }] }, [
        cycle({
          status: "charging",
          providerPaymentId: null,
          paidAt: null,
          dueAt: day("2027-01-21"),
        }),
      ]),
    ).toEqual(["anbieter_bezahlt"]);
    // Ohne Abfrage (Adyen): kein Vergleich
    expect(run({ gocardless: null })).toEqual([]);
  });

  it("Fehler stehen vor Warnungen; Zusammenfassung je Art", () => {
    const f = reconcile(
      input({
        contracts: [contract(), contract({ id: "c2", number: 2, billingFrom: null })],
        cycles: [cycle({ status: "scheduled" }), cycle({ contractId: "c2" })],
        shopify: null,
        orders: null,
      }),
    );
    expect(f.map((x) => x.level)).toEqual(["fehler", "warnung"]);
    expect(summarizeFindings(f)).toEqual({ abbuchung_vor_stichtag: 1, zyklus_ueberfaellig: 1 });
  });
});

describe("Trockenlauf", () => {
  it("liest die Liste der Altplattform (Euro oder Cent)", () => {
    expect(readLegacyCharges('subscription_id,amount\n100,"19,90"\n101,2490\n\n')).toEqual({
      ok: true,
      charges: [
        { legacyId: "100", amount: 1990 },
        { legacyId: "101", amount: 2490 },
      ],
    });
    expect(readLegacyCharges("id,betrag\n1,2")).toMatchObject({ ok: false });
    expect(readLegacyCharges("subscription_id,amount\n1,abc")).toEqual({
      ok: false,
      error: "Zeile 2: subscription_id oder amount ungültig.",
    });
  });

  it("vergleicht Anzahl, Summe und je Abo", () => {
    const r = compareDryRun(
      "2027-01-21",
      [
        { legacyId: "1", amount: 1990 },
        { legacyId: "2", amount: 2490 },
        { legacyId: "3", amount: 990 },
      ],
      [
        { legacyId: "1", amount: 1990 },
        { legacyId: "2", amount: 2990 },
        { legacyId: "4", amount: 1990 },
      ],
    );
    expect(r).toEqual({
      day: "2027-01-21",
      app: { count: 3, amount: 5470 },
      legacy: { count: 3, amount: 6970 },
      matched: 1,
      onlyApp: [{ legacyId: "3", amount: 990 }],
      onlyLegacy: [{ legacyId: "4", amount: 1990 }],
      amountDiffs: [{ legacyId: "2", app: 2490, legacy: 2990 }],
    });
  });
});
