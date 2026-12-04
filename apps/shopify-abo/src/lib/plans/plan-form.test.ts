import { describe, expect, it } from "vitest";
import { parsePlanForm } from "./plan-form";

const form = (values: Record<string, string>) => (name: string) => values[name] ?? "";
const monthly = {
  name: "Classic monatlich",
  intervalCount: "1",
  intervalUnit: "month",
  discountType: "none",
  fixedDays: "21",
  pauseLimitPerYear: "2",
};

describe("parsePlanForm", () => {
  it("monatlich am 21. mit Pausen-Limit", () => {
    const r = parsePlanForm(form(monthly), { active: true, isGift: false });
    expect(r.ok && r.data).toMatchObject({
      intervalUnit: "month",
      intervalCount: 1,
      fixed: { days: [21], cutoffDays: 0 },
      pauseLimitPerYear: 2,
      isGift: false,
    });
  });

  it("Prepaid 6 für sich läuft danach weiter", () => {
    const r = parsePlanForm(
      form({ ...monthly, name: "Prepaid 6", prepaidDeliveries: "6", prepaidAfter: "continue" }),
      { active: true, isGift: false },
    );
    expect(r.ok && r.data.prepaid).toEqual({ deliveries: 6, after: "continue" });
  });

  it("Geschenk endet immer nach dem Block und muss Prepaid sein", () => {
    const gift = parsePlanForm(
      form({ ...monthly, name: "Geschenk 3", prepaidDeliveries: "3", prepaidAfter: "continue" }),
      { active: true, isGift: true },
    );
    expect(gift.ok && gift.data.prepaid).toEqual({ deliveries: 3, after: "end" });
    const noPrepaid = parsePlanForm(form(monthly), { active: true, isGift: true });
    expect(noPrepaid.ok).toBe(false);
  });

  it("erste Box gratis (Grundrabatt 100 %), ab der 2. regulär", () => {
    const r = parsePlanForm(
      form({
        ...monthly,
        name: "Kampagne erste Box gratis",
        minDeliveries: "3",
        discountType: "percent",
        discountValue: "100",
        stepFrom0: "2",
        stepType0: "none",
      }),
      { active: true, isGift: false },
    );
    expect(r.ok && r.data.discountSteps).toEqual([{ from: 2, discount: { type: "none" } }]);
    // Staffeln beginnen frühestens mit der 2. Lieferung (die 1. regelt der Grundrabatt)
    const wrong = parsePlanForm(form({ ...monthly, stepFrom0: "1", stepType0: "none" }), {
      active: true,
      isGift: false,
    });
    expect(!wrong.ok && wrong.fieldErrors.discountSteps).toMatch(/2\. Lieferung/);
  });

  it("meldet Fehler deutsch je Feld", () => {
    const r = parsePlanForm(
      form({
        ...monthly,
        name: "x",
        discountType: "percent",
        discountValue: "150",
        giftVariantId: "123",
      }),
      { active: true, isGift: false },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.fieldErrors.name).toMatch(/Namen/);
      expect(r.fieldErrors.discount).toMatch(/Prozent/);
      expect(r.fieldErrors.gift).toMatch(/Variante/);
    }
  });
});
