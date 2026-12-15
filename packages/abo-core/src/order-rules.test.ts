import { describe, expect, it } from "vitest";
import {
  DEFAULT_COOL,
  DEFAULT_ORDER_TAGS,
  checkCoolSettings,
  checkOrderTagSettings,
  coolReady,
  orderTags,
  voucherCode,
  voucherExpiry,
  vouchersForOrder,
  type OrderFacts,
} from "./order-rules.js";

const facts = (over: Partial<OrderFacts> = {}): OrderFacts => ({
  cancelled: false,
  paid: true,
  customerOrders: 1,
  customerTags: [],
  metafields: {},
  subscriber: true,
  gift: false,
  existingTags: [],
  ...over,
});

describe("Bestell-Tags für easyDHL", () => {
  it("Erstbestellung eines Abos: Neukunde, Abonnent, payment-ok", () => {
    expect(orderTags(facts(), DEFAULT_ORDER_TAGS)).toEqual(["Neukunde", "Abonnent", "payment-ok"]);
  });

  it("Prime und Alkohol aus Kunden-Tag (ohne Groß-/Kleinschreibung) oder Metafeld", () => {
    const s = {
      ...DEFAULT_ORDER_TAGS,
      alcoholSource: { customerTag: "", metafield: "custom.alkohol" },
    };
    expect(
      orderTags(
        facts({
          customerOrders: 5,
          customerTags: ["PRIME"],
          metafields: { "custom.alkohol": "true" },
        }),
        s,
      ),
    ).toEqual(["Prime", "Alkohol", "Abonnent", "payment-ok"]);
    expect(
      orderTags(facts({ customerOrders: 5, metafields: { "custom.alkohol": "false" } }), s),
    ).toEqual(["Abonnent", "payment-ok"]);
  });

  it("ohne Zahlung kein payment-ok; vorhandene Tags nicht doppelt; storniert gar nichts", () => {
    expect(orderTags(facts({ paid: false, gift: true }), DEFAULT_ORDER_TAGS)).toEqual([
      "Neukunde",
      "Abonnent",
      "Geschenk",
    ]);
    expect(
      orderTags(facts({ existingTags: ["neukunde", "payment-ok"] }), DEFAULT_ORDER_TAGS),
    ).toEqual(["Abonnent"]);
    expect(orderTags(facts({ cancelled: true }), DEFAULT_ORDER_TAGS)).toEqual([]);
  });

  it("leerer Tag-Name schaltet das Merkmal ab", () => {
    expect(orderTags(facts(), { ...DEFAULT_ORDER_TAGS, newCustomer: "", subscriber: " " })).toEqual(
      ["payment-ok"],
    );
  });

  it("prüft die Einstellungen", () => {
    expect(checkOrderTagSettings(DEFAULT_ORDER_TAGS)).toEqual({});
    expect(
      checkOrderTagSettings({
        ...DEFAULT_ORDER_TAGS,
        gift: "a,b",
        prime: "payment-ok",
        primeSource: { customerTag: "", metafield: "prime" },
      }),
    ).toEqual({
      gift: "Ohne Komma – Shopify trennt Tags damit.",
      prime: "payment-ok setzt die App selbst.",
      "primeSource.metafield": "Format: namespace.key, z. B. custom.prime",
    });
  });
});

describe("Cool-Gutscheine", () => {
  it("Anzahl je Paket-Variante und Menge", () => {
    const packages = new Map([
      ["gid://shopify/ProductVariant/2", 2],
      ["gid://shopify/ProductVariant/4", 4],
    ]);
    expect(
      vouchersForOrder(
        [
          { variantGid: "gid://shopify/ProductVariant/4", quantity: 2 },
          { variantGid: "gid://shopify/ProductVariant/2", quantity: 1 },
          { variantGid: "gid://shopify/ProductVariant/9", quantity: 1 },
          { variantGid: null, quantity: 1 },
        ],
        packages,
      ),
    ).toBe(10);
  });

  it("Code lesbar, ohne verwechselbare Zeichen", () => {
    const code = voucherCode("COOL", new Uint8Array([0, 1, 2, 3, 30, 31, 32, 255]));
    expect(code).toBe("COOL-ABCD-9ABH");
    expect(code.slice(5)).not.toMatch(/[01OIL]/);
    expect(() => voucherCode("COOL", new Uint8Array(4))).toThrow();
  });

  it("läuft nach drei Jahren am Ende des Tages ab", () => {
    expect(voucherExpiry(new Date("2027-02-03T10:00:00Z"), 3).toISOString()).toBe(
      "2030-02-03T22:59:59.000Z",
    );
  });

  it("Einstellungen: fertig erst mit Kollektion und Wert", () => {
    expect(coolReady(DEFAULT_COOL)).toContain("Kollektion");
    expect(
      coolReady({
        ...DEFAULT_COOL,
        collectionGid: "gid://shopify/Collection/1",
        voucherValue: 2499,
      }),
    ).toBeNull();
    expect(checkCoolSettings({ ...DEFAULT_COOL, prefix: "cool", validityYears: 9 })).toEqual({
      prefix: "2–10 Großbuchstaben oder Ziffern.",
      validityYears: "1 bis 5 Jahre.",
    });
  });
});
