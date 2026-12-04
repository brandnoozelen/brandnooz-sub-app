/*
 * Quelle: wawisys packages/db/src/subscription-metrics.test.ts (Stand 03.12.2026), kopiert am 04.12.2026.
 * Änderungen gegenüber dem Original stehen als „Abo-App:“-Kommentar im Code.
 */
import { describe, expect, it } from "vitest";
import {
  addMonths,
  cohorts,
  deliveriesPerMonth,
  monthKey,
  monthlySeries,
  reasonCounts,
  type MetricsContract,
} from "./subscription-metrics.js";

const at = (iso: string) => new Date(iso);
const now = at("2026-11-15T10:00:00Z");

function abo(start: string, extra: Partial<MetricsContract> = {}): MetricsContract {
  return {
    status: "active",
    startedAt: at(start),
    cancelledAt: null,
    updatedAt: at(start),
    cancelReason: null,
    ...extra,
  };
}

describe("Monate", () => {
  it("Berliner Monat: 31.10. 23:30 UTC ist schon November", () => {
    expect(monthKey(at("2026-10-31T23:30:00Z"))).toBe("2026-11");
  });

  it("addMonths über den Jahreswechsel", () => {
    expect(addMonths("2026-11", 2)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
  });

  it("Lieferungen je Monat", () => {
    expect(deliveriesPerMonth("month", 1)).toBe(1);
    expect(deliveriesPerMonth("month", 2)).toBe(0.5);
    expect(deliveriesPerMonth("week", 4)).toBeCloseTo(1.083, 3);
    expect(deliveriesPerMonth("year", 1)).toBeCloseTo(1 / 12);
  });
});

describe("monthlySeries", () => {
  const contracts = [
    abo("2026-08-10T10:00:00Z"),
    abo("2026-09-05T10:00:00Z", {
      status: "cancelled",
      cancelledAt: at("2026-10-20T10:00:00Z"),
      cancelReason: "Zu teuer",
    }),
    abo("2026-09-20T10:00:00Z", { status: "failed", updatedAt: at("2026-10-02T10:00:00Z") }),
    // im selben Monat begonnen und gekündigt
    abo("2026-10-03T10:00:00Z", {
      status: "cancelled",
      cancelledAt: at("2026-10-25T10:00:00Z"),
    }),
    abo("2026-11-02T10:00:00Z"),
  ];

  it("neue, Abgänge, laufend am Monatsanfang und Abwanderung", () => {
    const rows = monthlySeries(contracts, 4, now);
    expect(rows.map((r) => r.month)).toEqual(["2026-08", "2026-09", "2026-10", "2026-11"]);
    const oct = rows[2]!;
    expect(oct).toMatchObject({ started: 1, stopped: 3, runningAtStart: 3 });
    // Quote nur über die drei vom Monatsanfang: zwei davon gingen
    expect(oct.churnRate).toBeCloseTo(2 / 3);
    expect(rows[3]).toMatchObject({ started: 1, stopped: 0, runningAtStart: 1, churnRate: 0 });
    expect(rows[0]!.churnRate).toBeNull();
  });

  it("Kohorten: Bindung nach Startmonat, Zukunft bleibt leer", () => {
    const rows = cohorts(contracts, 4, now);
    expect(rows.map((r) => [r.month, r.size])).toEqual([
      ["2026-11", 1],
      ["2026-10", 1],
      ["2026-09", 2],
      ["2026-08", 1],
    ]);
    const sep = rows.find((r) => r.month === "2026-09")!;
    // Anfang Oktober laufen beide (Abgänge erst im Oktober), Anfang November keins mehr
    expect(sep.retention).toEqual([1, 0, null, null, null]);
    expect(rows.find((r) => r.month === "2026-11")!.retention).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("Kündigungsgründe seit einem Monat, häufigste zuerst", () => {
    expect(
      reasonCounts(
        [
          ...contracts,
          abo("2026-06-01T10:00:00Z", {
            status: "cancelled",
            cancelledAt: at("2026-07-01T10:00:00Z"),
            cancelReason: "Zu viel",
          }),
          abo("2026-09-01T10:00:00Z", {
            status: "cancelled",
            cancelledAt: at("2026-11-01T10:00:00Z"),
            cancelReason: "Zu teuer",
          }),
        ],
        "2026-08",
      ),
    ).toEqual([
      { reason: "Zu teuer", count: 2 },
      { reason: "Ohne Angabe", count: 1 },
    ]);
  });
});
