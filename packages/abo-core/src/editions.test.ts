import { describe, expect, it } from "vitest";
import {
  defaultEdition,
  editionIssues,
  editionsOnSale,
  firstRenewal,
  type PuppyProtection,
} from "./editions.js";
import { addMonths } from "./subscription-metrics.js";
import { berlinDay, type PlanTerms } from "./subscription-rules.js";

const monthly: Pick<PlanTerms, "intervalUnit" | "intervalCount" | "fixed" | "prepaid" | "trial"> = {
  intervalUnit: "month",
  intervalCount: 1,
  fixed: { days: [21], cutoffDays: 0 },
  prepaid: null,
  trial: null,
};
const shift: PuppyProtection = { days: 7, mode: "shift", region: "DE" };
const next: PuppyProtection = { ...shift, mode: "next" };
const at = (iso: string) => new Date(iso);
const day = (d: Date) => berlinDay(d);

describe("Ausgaben", () => {
  it("Monate rechnen und Vorgabe 15.–15.", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
    expect(defaultEdition("2027-02")).toEqual({
      month: "2027-02",
      title: "Februar 2027",
      saleFrom: "2027-01-15",
      saleUntil: "2027-03-15",
      deliveryNote: "",
    });
  });

  it("immer zwei Ausgaben im Verkauf: laufende und nächste", () => {
    const all = ["2027-01", "2027-02", "2027-03"].map((m) => defaultEdition(m));
    expect(editionsOnSale(all, "2027-02-01").map((e) => e.month)).toEqual(["2027-01", "2027-02"]);
    expect(editionsOnSale(all, "2027-02-20").map((e) => e.month)).toEqual(["2027-02", "2027-03"]);
  });

  it("prüft Eingaben", () => {
    expect(editionIssues({ ...defaultEdition("2027-02"), saleUntil: "2027-01-01" })).toEqual([
      { field: "saleUntil", message: "Ende liegt vor dem Beginn." },
    ]);
    expect(editionIssues({ ...defaultEdition("2027-02"), month: "2027-13" })[0]?.field).toBe(
      "month",
    );
  });
});

describe("erste Abbuchung", () => {
  it("laufende Ausgabe: am 21. desselben Monats (bezahlt die nächste Box)", () => {
    const r = firstRenewal({
      orderedAt: at("2027-01-10T12:00:00Z"),
      terms: monthly,
      edition: "2027-01",
      puppy: shift,
    });
    expect(day(r.at)).toBe("2027-01-21");
    expect(r.at.toISOString()).toBe("2027-01-21T05:00:00.000Z");
    expect(r.protected).toBe(false);
  });

  it("Abnahme A3: nächste Ausgabe → erste Abbuchung einen Monat später", () => {
    const r = firstRenewal({
      orderedAt: at("2027-01-10T12:00:00Z"),
      terms: monthly,
      edition: "2027-02",
      puppy: shift,
    });
    expect(day(r.at)).toBe("2027-02-21");
  });

  it("Welpenschutz a: um die Werktage verschieben", () => {
    // Fr 15.01. + 7 Werktage = Di 26.01.
    const r = firstRenewal({
      orderedAt: at("2027-01-15T12:00:00Z"),
      terms: monthly,
      edition: "2027-01",
      puppy: shift,
    });
    expect([day(r.regular), day(r.at), r.protected]).toEqual(["2027-01-21", "2027-01-26", true]);
  });

  it("Welpenschutz b: auf den nächsten 21.", () => {
    const r = firstRenewal({
      orderedAt: at("2027-01-15T12:00:00Z"),
      terms: monthly,
      edition: "2027-01",
      puppy: next,
    });
    expect(day(r.at)).toBe("2027-02-21");
    expect(r.at.toISOString()).toBe("2027-02-21T05:00:00.000Z");
  });

  it("Welpenschutz mit Feiertagen der Region", () => {
    // Mi 26.05.2027 + 7 Werktage: in Bayern zählt Fronleichnam (27.05.) nicht
    const terms = { ...monthly, fixed: { days: [4], cutoffDays: 0 } };
    const de = firstRenewal({
      orderedAt: at("2027-05-26T10:00:00Z"),
      terms,
      edition: "2027-06",
      puppy: shift,
    });
    const by = firstRenewal({
      orderedAt: at("2027-05-26T10:00:00Z"),
      terms,
      edition: "2027-06",
      puppy: { ...shift, region: "DE-BY" },
    });
    expect([day(de.at), day(by.at)]).toEqual(["2027-06-04", "2027-06-07"]);
  });

  it("Prepaid 3 ab Februar: nächste Abbuchung am 21. April (für Mai)", () => {
    const r = firstRenewal({
      orderedAt: at("2027-01-10T12:00:00Z"),
      terms: { ...monthly, prepaid: { deliveries: 3, after: "continue" } },
      edition: "2027-02",
      puppy: shift,
    });
    expect(day(r.at)).toBe("2027-04-21");
  });

  it("ohne Ausgabe: nächster 21. nach der Bestellung", () => {
    const r = firstRenewal({
      orderedAt: at("2027-01-05T12:00:00Z"),
      terms: monthly,
      edition: null,
      puppy: shift,
    });
    expect(day(r.at)).toBe("2027-01-21");
    const p = firstRenewal({
      orderedAt: at("2027-01-05T12:00:00Z"),
      terms: { ...monthly, prepaid: { deliveries: 6, after: "end" } },
      edition: null,
      puppy: shift,
    });
    expect(day(p.at)).toBe("2027-06-21");
  });

  it("Intervall-Plan ohne feste Termine: ein Intervall später, gleiche Uhrzeit", () => {
    const r = firstRenewal({
      orderedAt: at("2027-01-05T12:00:00Z"),
      terms: { ...monthly, fixed: null, intervalUnit: "week", intervalCount: 2 },
      edition: null,
      puppy: shift,
    });
    expect(r.at.toISOString()).toBe("2027-01-19T12:00:00.000Z");
  });

  it("ohne Welpenschutz nie am Bestelltag oder davor", () => {
    const r = firstRenewal({
      orderedAt: at("2027-01-21T09:00:00Z"),
      terms: monthly,
      edition: "2027-01",
      puppy: { ...shift, days: 0 },
    });
    expect(day(r.at)).toBe("2027-01-22");
  });
});
