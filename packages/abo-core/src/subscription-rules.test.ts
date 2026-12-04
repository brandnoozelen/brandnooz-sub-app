/*
 * Quelle: wawisys packages/db/src/subscription-rules.test.ts (Stand 03.12.2026), kopiert am 04.12.2026.
 * Änderungen gegenüber dem Original stehen als „Abo-App:“-Kommentar im Code.
 */
import { describe, expect, it } from "vitest";
import {
  applyDiscount,
  atBerlinDay,
  berlinDay,
  cancellationEffectiveAfter,
  deliveryDate,
  describeDiscount,
  describeInterval,
  describeSchedule,
  discountFor,
  firstFixedDelivery,
  fixedDeliveryDate,
  initialSchedule,
  minimumTermMonths,
  nextDate,
  planIssues,
  prepaidPrice,
  priceForDelivery,
  renewalShipping,
  subscriptionFacts,
  withoutPrepaidNote,
  withPrepaidNote,
  type PlanTerms,
} from "./subscription-rules.js";

const berlin = (iso: string) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Berlin",
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(iso));

const terms = (overrides: Partial<PlanTerms> = {}): PlanTerms => ({
  name: "Alle 4 Wochen",
  intervalUnit: "week",
  intervalCount: 4,
  discount: { type: "percent", value: 10 },
  discountSteps: [{ from: 4, discount: { type: "percent", value: 15 } }],
  minDeliveries: null,
  maxDeliveries: null,
  setupFee: 0,
  minOrderValue: null,
  shipping: "normal",
  ...overrides,
});

describe("nextDate", () => {
  it("31.01. + 1 Monat = 28.02., danach wieder 31.03. (Ankertag)", () => {
    const start = new Date("2027-01-31T09:00:00+01:00");
    const feb = nextDate(start, "month", 1);
    expect(berlin(feb.toISOString())).toBe("2027-02-28 09:00");
    expect(berlin(nextDate(feb, "month", 1, 31).toISOString())).toBe("2027-03-31 09:00");
    expect(berlin(deliveryDate(start, "month", 1, 3).toISOString())).toBe("2027-03-31 09:00");
  });

  it("Schaltjahr: 31.01.2028 + 1 Monat = 29.02.", () => {
    const start = new Date("2028-01-31T09:00:00+01:00");
    expect(berlin(nextDate(start, "month", 1).toISOString())).toBe("2028-02-29 09:00");
    expect(berlin(nextDate(new Date("2028-02-29T09:00:00+01:00"), "year", 1).toISOString())).toBe(
      "2029-02-28 09:00",
    );
  });

  it("hält die Berliner Uhrzeit über die Zeitumstellung", () => {
    const start = new Date("2027-03-20T08:00:00+01:00"); // Winterzeit
    const next = nextDate(start, "week", 2); // 03.04., Sommerzeit
    expect(berlin(next.toISOString())).toBe("2027-04-03 08:00");
    expect(next.getTime() - start.getTime()).toBe(14 * 86_400_000 - 3_600_000);
  });

  it("Tage und Wochen über das Monatsende", () => {
    const start = new Date("2027-12-28T10:00:00+01:00");
    expect(berlin(nextDate(start, "day", 5).toISOString())).toBe("2028-01-02 10:00");
    expect(berlin(nextDate(start, "week", 4).toISOString())).toBe("2028-01-25 10:00");
  });
});

describe("Preis je Lieferung", () => {
  it("Mehrartikel-Rabatt ab 2 Positionen, es gilt der günstigere", () => {
    const t = {
      ...terms(),
      multiDiscount: { minLines: 2, discount: { type: "percent" as const, value: 20 } },
    };
    expect(priceForDelivery(1290, t, 1, 1)).toBe(1161);
    expect(priceForDelivery(1290, t, 1, 2)).toBe(1032);
    const small = {
      ...t,
      multiDiscount: { ...t.multiDiscount, discount: { type: "percent" as const, value: 12 } },
    };
    // Staffel ab der 4. Lieferung (15 %) schlägt die 12 %
    expect(priceForDelivery(1290, small, 4, 3)).toBe(1096);
    expect(priceForDelivery(1290, small, 1, 3)).toBe(1135);
  });

  it("Grundrabatt bis zur 3. Lieferung, ab der 4. die Staffel", () => {
    const t = terms();
    expect(priceForDelivery(1290, t, 1)).toBe(1161);
    expect(priceForDelivery(1290, t, 3)).toBe(1161);
    expect(priceForDelivery(1290, t, 4)).toBe(1096); // Rabatt 193,5 → 194 (kaufmännisch)
    expect(priceForDelivery(1290, t, 12)).toBe(1096);
  });

  it("spätere Staffel gewinnt, Reihenfolge egal", () => {
    const t = terms({
      discountSteps: [
        { from: 6, discount: { type: "percent", value: 20 } },
        { from: 3, discount: { type: "percent", value: 15 } },
      ],
    });
    expect(discountFor(t, 2)).toEqual({ type: "percent", value: 10 });
    expect(discountFor(t, 5)).toEqual({ type: "percent", value: 15 });
    expect(discountFor(t, 6)).toEqual({ type: "percent", value: 20 });
  });

  it("Betrag, Festpreis, nie negativ", () => {
    expect(applyDiscount(1000, { type: "amount", value: 250 })).toBe(750);
    expect(applyDiscount(200, { type: "amount", value: 250 })).toBe(0);
    expect(applyDiscount(1000, { type: "fixed", value: 890 })).toBe(890);
    expect(applyDiscount(1000, { type: "none" })).toBe(1000);
    expect(applyDiscount(999, { type: "percent", value: 100 })).toBe(0);
  });
});

describe("planIssues", () => {
  it("gültiger Plan ohne Hinweise", () => {
    expect(planIssues(terms())).toEqual([]);
  });

  it("Mindestlaufzeit höchstens 24 Monate (§ 309 Nr. 9 BGB)", () => {
    expect(
      planIssues(terms({ intervalUnit: "month", intervalCount: 1, minDeliveries: 24 })),
    ).toEqual([]);
    const issues = planIssues(
      terms({ intervalUnit: "month", intervalCount: 1, minDeliveries: 25 }),
    );
    expect(issues.map((i) => i.field)).toEqual(["minDeliveries"]);
    expect(issues[0]!.message).toContain("24 Monate");
    // 27 × 4 Wochen ≈ 24,9 Monate
    expect(planIssues(terms({ minDeliveries: 27 }))).toHaveLength(1);
    expect(planIssues(terms({ minDeliveries: 26 }))).toEqual([]);
  });

  it("weitere Fehler", () => {
    const fields = (t: Partial<PlanTerms>) => planIssues(terms(t)).map((i) => i.field);
    expect(fields({ intervalCount: 0 })).toEqual(["intervalCount"]);
    expect(fields({ intervalUnit: "year", intervalCount: 3 })).toEqual(["intervalCount"]);
    expect(fields({ discount: { type: "percent", value: 0 } })).toEqual(["discount"]);
    expect(fields({ discountSteps: [{ from: 1, discount: { type: "none" } }] })).toEqual([
      "discountSteps",
    ]);
    expect(
      fields({
        discountSteps: [
          { from: 3, discount: { type: "none" } },
          { from: 3, discount: { type: "none" } },
        ],
      }),
    ).toEqual(["discountSteps"]);
    expect(fields({ minDeliveries: 6, maxDeliveries: 3 })).toEqual(["minDeliveries"]);
    expect(fields({ setupFee: -1 })).toEqual(["setupFee"]);
  });
});

describe("Laufzeit und Texte", () => {
  it("Kündigung wirkt frühestens nach der Mindestlaufzeit", () => {
    expect(cancellationEffectiveAfter({ minDeliveries: null }, 2)).toBe(2);
    expect(cancellationEffectiveAfter({ minDeliveries: 6 }, 2)).toBe(6);
    expect(cancellationEffectiveAfter({ minDeliveries: 6 }, 8)).toBe(8);
    expect(
      minimumTermMonths(terms({ intervalUnit: "month", intervalCount: 3, minDeliveries: 4 })),
    ).toBe(12);
  });

  it("deutsche Beschreibungen", () => {
    expect(describeInterval("week", 1)).toBe("jede Woche");
    expect(describeInterval("week", 4)).toBe("alle 4 Wochen");
    expect(describeInterval("month", 2)).toBe("alle 2 Monate");
    expect(describeDiscount({ type: "percent", value: 10 })).toBe("10 %");
    expect(describeDiscount({ type: "fixed", value: 990 })).toMatch(/^Festpreis 9,90\s€$/);
  });
});

describe("subscriptionFacts", () => {
  // 29.10.2026, 10:00 in Berlin
  const start = new Date("2026-10-29T09:00:00Z");
  const nbsp = (text: string) => text.replace(/\u00a0/g, " ");

  it("Staffel, Gebühr, Versand und Kündigung als Sätze", () => {
    const facts = subscriptionFacts(
      terms({
        intervalUnit: "week",
        intervalCount: 4,
        discount: { type: "percent", value: 10 },
        discountSteps: [{ from: 4, discount: { type: "percent", value: 15 } }],
        setupFee: 300,
        shipping: "free",
      }),
      [{ listPrice: 1490, quantity: 2 }],
      start,
    ).map(nbsp);
    expect(facts).toEqual([
      "Lieferung alle 4 Wochen, die zweite voraussichtlich am 26. November 2026",
      // 2 × 13,41 €, ab der 4. Lieferung 2 × 12,66 €
      "Preis je Lieferung: 26,82 € für die 1. Lieferung, ab der 4. Lieferung 25,32 €",
      "Einmalige Einrichtungsgebühr: 3,00 €",
      "Versand kostenlos",
      "Läuft unbefristet",
      "Jederzeit zur nächsten Lieferung kündbar",
    ]);
  });

  it("gleicher Preis je Lieferung, Mindestlaufzeit und Ende", () => {
    const facts = subscriptionFacts(
      terms({
        intervalUnit: "month",
        intervalCount: 1,
        discount: { type: "none" },
        discountSteps: [{ from: 8, discount: { type: "percent", value: 20 } }],
        minDeliveries: 3,
        maxDeliveries: 6,
      }),
      [{ listPrice: 900, quantity: 1 }],
      start,
    ).map(nbsp);
    // Die Staffel ab der 8. Lieferung liegt hinter dem Ende – kein Preiswechsel
    expect(facts).toContain("Preis je Lieferung: 9,00 €");
    expect(facts).toContain("Endet automatisch nach 6 Lieferungen");
    expect(facts).toContain(
      "Mindestlaufzeit 3 Lieferungen, danach jederzeit zur nächsten Lieferung kündbar",
    );
    expect(facts[0]).toBe("Lieferung jeden Monat, die zweite voraussichtlich am 29. November 2026");
  });
});

describe("renewalShipping", () => {
  const zone = { price: 490, freeFrom: 5000, subscriptionPrice: null };
  it("gratis und „nur erste“ kosten bei Verlängerungen nichts", () => {
    expect(renewalShipping("free", zone, 1000)).toBe(0);
    expect(renewalShipping("first_only", zone, 1000)).toBe(0);
  });
  it("normal: Abo-Versand der Zone, sonst Versand mit Grenze", () => {
    expect(renewalShipping("normal", zone, 1000)).toBe(490);
    expect(renewalShipping("normal", zone, 5000)).toBe(0);
    expect(renewalShipping("normal", { ...zone, subscriptionPrice: 290 }, 9000)).toBe(290);
    expect(renewalShipping("normal", { ...zone, subscriptionPrice: 0 }, 100)).toBe(0);
  });
});

describe("Berliner Tage", () => {
  it("Tag ↔ Zeitpunkt mit gleicher Uhrzeit, auch über die Zeitumstellung", () => {
    const at = new Date("2026-10-20T07:30:00Z"); // 09:30 Sommerzeit
    expect(berlinDay(at)).toBe("2026-10-20");
    expect(atBerlinDay("2026-11-03", at)!.toISOString()).toBe("2026-11-03T08:30:00.000Z");
    expect(atBerlinDay("2026-02-30", at)).toBeNull();
    expect(atBerlinDay("morgen", at)).toBeNull();
  });
});

describe("Probezeit und feste Termine (S7)", () => {
  const magazine = terms({
    intervalUnit: "month",
    intervalCount: 1,
    fixed: { days: [1, 15], cutoffDays: 5 },
  });

  it("Bestellschluss: bis 5 Tage vorher zum nächsten Termin, danach zum übernächsten", () => {
    const fixed = magazine.fixed!;
    expect(
      berlin(firstFixedDelivery(new Date("2027-03-10T12:00:00+01:00"), fixed).toISOString()),
    ).toBe("2027-03-15 12:00");
    expect(
      berlin(firstFixedDelivery(new Date("2027-03-11T12:00:00+01:00"), fixed).toISOString()),
    ).toBe("2027-04-01 12:00");
    const first = firstFixedDelivery(new Date("2027-03-11T12:00:00+01:00"), fixed);
    expect([1, 2, 3, 4].map((k) => berlinDay(fixedDeliveryDate(first, fixed, k)))).toEqual([
      "2027-04-01",
      "2027-04-15",
      "2027-05-01",
      "2027-05-15",
    ]);
    expect(describeSchedule(magazine)).toBe("jeden 1. und 15. des Monats");
  });

  it("Probezeit: erste Lieferung gratis, zweite nach 14 Tagen, Takt danach von dort", () => {
    const t = terms({ trial: { days: 14, percent: 100 } });
    const start = new Date("2027-03-10T12:00:00+01:00");
    const schedule = initialSchedule(t, start);
    expect(berlinDay(schedule.second)).toBe("2027-03-24");
    expect(schedule).toMatchObject({ anchorCycle: 2 });
    expect(priceForDelivery(1290, t, 1)).toBe(0);
    expect(priceForDelivery(1290, t, 2)).toBe(1161);
    expect(subscriptionFacts(t, [{ listPrice: 1290, quantity: 1 }], start).join(" ")).toContain(
      "Probezeit 14 Tage: die erste Lieferung gratis",
    );
  });

  it("Prüfungen: Probezeit ohne Mindestlaufzeit, Tage 1–28, nicht beides zusammen", () => {
    const fields = (o: Partial<PlanTerms>) => planIssues(terms(o)).map((i) => i.field);
    expect(fields({ trial: { days: 14, percent: 100 }, minDeliveries: 3 })).toContain("trial");
    expect(fields({ fixed: { days: [30], cutoffDays: 5 } })).toContain("fixed");
    expect(
      fields({ fixed: { days: [1], cutoffDays: 5 }, trial: { days: 7, percent: 50 } }),
    ).toContain("fixed");
    expect(fields({ fixed: { days: [1, 15], cutoffDays: 5 } })).toEqual([]);
  });
});

describe("Prepaid (S7)", () => {
  it("Blockpreis: Lieferungen einzeln mit Staffel gerechnet", () => {
    // 10 € mit 10 %, ab der 4. Lieferung 15 %: 3 × 9 € + 3 × 8,50 €
    const t = terms({ prepaid: { deliveries: 6, after: "end" } });
    expect(prepaidPrice(1000, t, 1)).toBe(3 * 900 + 3 * 850);
    expect(prepaidPrice(1000, terms(), 1)).toBe(900);
  });

  it("prüft Block, Laufzeit und Ausschlüsse", () => {
    const ok = terms({ prepaid: { deliveries: 6, after: "end" } });
    expect(planIssues(ok)).toEqual([]);
    expect(planIssues({ ...ok, prepaid: { deliveries: 1, after: "end" } })[0]?.field).toBe(
      "prepaid",
    );
    // 13 × 2 Monate = 26 Monate
    expect(
      planIssues({
        ...ok,
        intervalUnit: "month",
        intervalCount: 2,
        prepaid: { deliveries: 13, after: "end" },
      }).map((i) => i.message),
    ).toContain("Ein Prepaid-Block darf höchstens 24 Monate dauern (§ 309 Nr. 9 BGB).");
    expect(planIssues({ ...ok, maxDeliveries: 6 }).map((i) => i.field)).toContain("prepaid");
    expect(planIssues({ ...ok, trial: { days: 14, percent: 100 } }).map((i) => i.field)).toContain(
      "prepaid",
    );
  });

  it("Kündigung wirkt erst nach den bezahlten Lieferungen", () => {
    expect(cancellationEffectiveAfter(terms(), 2, 6)).toBe(6);
    expect(cancellationEffectiveAfter(terms(), 7, 6)).toBe(7);
  });

  it("Texte: Blockpreis und was danach kommt", () => {
    const start = new Date("2026-11-02T10:00:00Z");
    const facts = subscriptionFacts(
      terms({ discountSteps: [], prepaid: { deliveries: 6, after: "end" } }),
      [{ listPrice: 1000, quantity: 2 }],
      start,
    );
    expect(facts[0]!.replace(/\u00a0/g, " ")).toBe(
      "6 Lieferungen alle 4 Wochen, einmal bezahlt: 108,00 € (18,00 € je Lieferung)",
    );
    expect(facts.at(-1)).toMatch(/^Endet automatisch nach der 6. Lieferung/);
    const going = subscriptionFacts(
      terms({ discountSteps: [], prepaid: { deliveries: 3, after: "continue" } }),
      [{ listPrice: 1000, quantity: 1 }],
      start,
    );
    expect(going.at(-1)!.replace(/\u00a0/g, " ")).toMatch(
      /^Danach läuft das Abo weiter, je Lieferung bezahlt \(9,00 €/,
    );
  });

  it("Vermerk an der Position", () => {
    expect(withPrepaidNote("Größe M", 6)).toBe("Größe M · 6 Lieferungen im Voraus");
    expect(withoutPrepaidNote(withPrepaidNote("Größe M", 6))).toBe("Größe M");
    expect(withoutPrepaidNote(withPrepaidNote("", 12))).toBe("");
  });
});
