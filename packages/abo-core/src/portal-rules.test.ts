import { describe, expect, it } from "vitest";
import {
  cancelCheck,
  offerDiscount,
  offerPauseUntil,
  pauseCheck,
  presentOffer,
  type PortalContractState,
} from "./portal-rules.js";
import type { PlanTerms } from "./subscription-rules.js";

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

const NOW = new Date("2027-05-02T10:00:00Z");
const NEXT = new Date("2027-05-21T04:00:00Z");

const contract = (over: Partial<PortalContractState> = {}): PortalContractState => ({
  status: "active",
  terms,
  deliveries: 3,
  prepaidThrough: null,
  endsAfterDelivery: null,
  nextBillingAt: NEXT,
  pauseYear: null,
  pausesInYear: 0,
  giftInfo: null,
  prepaidSwitchedAt: null,
  ...over,
});
const settings = { customerActions: ["pause" as const], pauseLimitPerYear: 2 };

describe("Pausieren", () => {
  it("verschiebt die nächste Box um einen Monat, zählt mit", () => {
    expect(pauseCheck(contract(), settings, NOW)).toEqual({
      ok: true,
      until: new Date("2027-06-21T04:00:00Z"),
      left: 1,
    });
  });

  it("höchstens 2 je Kalenderjahr, Reset am 1.1.", () => {
    const used = contract({ pauseYear: 2027, pausesInYear: 2 });
    expect(pauseCheck(used, settings, NOW)).toEqual({
      ok: false,
      reason: "Du hast dein Abo dieses Jahr schon 2× pausiert. Ab dem 1. Januar geht es wieder.",
    });
    expect(pauseCheck(contract({ pauseYear: 2026, pausesInYear: 2 }), settings, NOW).ok).toBe(true);
  });

  it("gesperrt: Mindestlaufzeit, Prepaid-Block, Geschenk, nicht erlaubt, nicht aktiv", () => {
    const reason = (c: PortalContractState, s = settings) => {
      const r = pauseCheck(c, s, NOW);
      return r.ok ? null : r.reason;
    };
    expect(reason(contract({ terms: { ...terms, minDeliveries: 6 } }))).toMatch(/Mindestlaufzeit/);
    expect(
      reason(
        contract({ terms: { ...terms, prepaid: { deliveries: 3, after: "continue" } as never } }),
      ),
    ).toMatch(/bezahlten Lieferungen/);
    expect(
      pauseCheck(
        contract({
          terms: { ...terms, prepaid: { deliveries: 3, after: "continue" } as never },
          prepaidSwitchedAt: NOW,
        }),
        settings,
        NOW,
      ).ok,
    ).toBe(true);
    expect(
      reason(contract({ giftInfo: { recipientEmail: null, message: "", from: "A" } })),
    ).toMatch(/Geschenk/);
    expect(reason(contract(), { ...settings, customerActions: [] })).toMatch(/nicht möglich/);
    expect(reason(contract({ status: "paused" }))).toMatch(/laufendes Abo/);
  });
});

describe("Kündigen", () => {
  it("zur nächsten Lieferung, nicht vor der Mindestlaufzeit; laufende Abbuchung kommt noch", () => {
    expect(cancelCheck(contract(), false)).toEqual({
      ok: true,
      endsAfterDelivery: 3,
      remaining: 0,
    });
    expect(cancelCheck(contract(), true)).toEqual({ ok: true, endsAfterDelivery: 4, remaining: 1 });
    expect(cancelCheck(contract({ terms: { ...terms, minDeliveries: 6 } }), false)).toEqual({
      ok: true,
      endsAfterDelivery: 6,
      remaining: 3,
    });
  });

  it("schon gekündigt, beendet, Geschenk-Prepaid endet von selbst", () => {
    expect(cancelCheck(contract({ status: "cancelled" }), false).ok).toBe(false);
    expect(cancelCheck(contract({ status: "ended" }), false).ok).toBe(false);
    expect(
      cancelCheck(
        contract({ terms: { ...terms, prepaid: { deliveries: 3, after: "end" } as never } }),
        false,
      ),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/automatisch/) });
  });
});

describe("Rückhalteangebote", () => {
  const reason = (offer: never) => ({ id: "r", label: "Grund", offer });
  it("Rabatt, Pause, Überspringen; Intervall noch nicht; höchstens eins je Jahr", () => {
    expect(
      presentOffer(
        reason({ type: "discount", percent: 15, deliveries: 3 } as never),
        contract(),
        false,
        NOW,
      ),
    ).toMatchObject({ type: "discount", title: "15 % Rabatt für dich" });
    expect(
      presentOffer(reason({ type: "pause", days: 60 } as never), contract(), false, NOW),
    ).toMatchObject({
      type: "pause",
      title: "2 Monate Pause statt Kündigung?",
    });
    expect(presentOffer(reason({ type: "skip" } as never), contract(), false, NOW)?.type).toBe(
      "skip",
    );
    expect(presentOffer(reason({ type: "interval" } as never), contract(), false, NOW)).toBeNull();
    expect(presentOffer(reason({ type: "skip" } as never), contract(), true, NOW)).toBeNull();
  });

  it("Pause aus dem Angebot landet auf einem Termin, nie vor dem bisherigen", () => {
    expect(offerPauseUntil(contract(), 60, NOW)).toEqual(new Date("2027-07-21T04:00:00Z"));
    expect(offerPauseUntil(contract(), 7, NOW)).toEqual(new Date("2027-06-21T04:00:00Z"));
  });

  it("Rabatt ab der nächsten nicht abgebuchten Lieferung", () => {
    expect(
      offerDiscount(contract(), { type: "discount", percent: 15, deliveries: 3 }, false),
    ).toEqual({
      percent: 15,
      fromDelivery: 4,
      toDelivery: 6,
    });
    expect(
      offerDiscount(contract(), { type: "discount", percent: 15, deliveries: 1 }, true),
    ).toEqual({
      percent: 15,
      fromDelivery: 5,
      toDelivery: 5,
    });
  });
});
