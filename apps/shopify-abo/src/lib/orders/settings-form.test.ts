import { describe, expect, it } from "vitest";
import { parseCoolPackages, parseCoolSettings, parseOrderTagSettings } from "./settings-form";

const getter = (values: Record<string, string>) => (name: string) => values[name] ?? "";

describe("Formulare A8", () => {
  it("Bestell-Tags: Komma und falsches Metafeld werden je Feld gemeldet", () => {
    const r = parseOrderTagSettings(
      getter({ newCustomer: "Neu,kunde", "primeSource.metafield": "prime" }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.fieldErrors.newCustomer).toMatch(/Komma/);
      expect(r.fieldErrors["primeSource.metafield"]).toMatch(/namespace\.key/);
    }
  });

  it("Cool: Betrag in Cent, Präfix groß, Häkchen", () => {
    const r = parseCoolSettings(
      getter({
        collectionGid: "gid://shopify/Collection/5",
        voucherValue: "24,99",
        validityYears: "3",
        prefix: "cool",
      }),
      (name) => name === "combinesWithProduct",
    );
    expect(r).toEqual({
      ok: true,
      data: {
        collectionGid: "gid://shopify/Collection/5",
        voucherValue: 2499,
        validityYears: 3,
        prefix: "COOL",
        combinesWithProduct: true,
        combinesWithOrder: false,
        combinesWithShipping: false,
      },
    });
    const bad = parseCoolSettings(
      getter({ voucherValue: "abc", validityYears: "9", prefix: "C" }),
      () => false,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok)
      expect(Object.keys(bad.fieldErrors).sort()).toEqual([
        "prefix",
        "validityYears",
        "voucherValue",
      ]);
  });

  it("Pakete: doppelte Variante und zu viele Gutscheine abgelehnt", () => {
    const v = "gid://shopify/ProductVariant/1";
    expect(
      parseCoolPackages(JSON.stringify([{ variantGid: v, title: "Box", vouchers: "2" }])),
    ).toEqual({
      ok: true,
      data: [{ variantGid: v, title: "Box", vouchers: 2 }],
    });
    expect(
      parseCoolPackages(
        JSON.stringify([
          { variantGid: v, title: "A", vouchers: 1 },
          { variantGid: v, title: "B", vouchers: 1 },
        ]),
      ).ok,
    ).toBe(false);
    expect(
      parseCoolPackages(JSON.stringify([{ variantGid: v, title: "A", vouchers: 13 }])).ok,
    ).toBe(false);
    expect(parseCoolPackages("{").ok).toBe(false);
  });
});
