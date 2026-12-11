import { describe, expect, it } from "vitest";
import { parseEditionForm, parseStartSettings } from "./form";

const form = (values: Record<string, string>) => (name: string) => values[name] ?? "";

describe("parseEditionForm", () => {
  it("nimmt eine gültige Ausgabe", () => {
    const r = parseEditionForm(
      form({
        month: "2027-02",
        title: " Februar 2027 ",
        saleFrom: "2027-01-15",
        saleUntil: "2027-03-15",
        deliveryNote: "Versand ab 25. Februar",
      }),
    );
    expect(r).toEqual({
      ok: true,
      data: {
        month: "2027-02",
        title: "Februar 2027",
        saleFrom: "2027-01-15",
        saleUntil: "2027-03-15",
        deliveryNote: "Versand ab 25. Februar",
      },
    });
  });

  it("meldet Fehler je Feld", () => {
    const r = parseEditionForm(
      form({ month: "Feb", saleFrom: "2027-03-01", saleUntil: "2027-02-01" }),
    );
    expect(!r.ok && r.fieldErrors).toMatchObject({
      month: expect.any(String),
      title: expect.any(String),
      saleUntil: "Ende liegt vor dem Beginn.",
    });
  });
});

describe("parseStartSettings", () => {
  it("Welpenschutz und Bundesland", () => {
    expect(
      parseStartSettings(
        form({ puppyProtectionDays: "7", puppyProtectionMode: "next", holidayRegion: "DE-HH" }),
      ),
    ).toEqual({
      ok: true,
      data: { puppyProtectionDays: 7, puppyProtectionMode: "next", holidayRegion: "DE-HH" },
    });
  });

  it("lehnt Unsinn ab", () => {
    const r = parseStartSettings(
      form({ puppyProtectionDays: "40", puppyProtectionMode: "x", holidayRegion: "AT" }),
    );
    expect(!r.ok && Object.keys(r.fieldErrors).sort()).toEqual([
      "holidayRegion",
      "puppyProtectionDays",
      "puppyProtectionMode",
    ]);
  });
});
