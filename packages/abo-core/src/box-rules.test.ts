/*
 * Quelle: wawisys packages/db/src/box-rules.test.ts (Stand 03.12.2026), kopiert am 04.12.2026.
 * Änderungen gegenüber dem Original stehen als „Abo-App:“-Kommentar im Code.
 */
import { describe, expect, it } from "vitest";
import { boxLabel, boxMonth, boxStock, describeMonth, pickIssue } from "./box-rules.js";

describe("Abo-Boxen (S7)", () => {
  const config = { kind: "pick" as const, categoryId: "k", count: 3 };

  it("prüft die Anzahl der Auswahl", () => {
    expect(pickIssue(config, [{ variantId: "a", quantity: 3 }])).toBeNull();
    expect(pickIssue(config, [{ variantId: "a", quantity: 2 }])).toBe(
      "Bitte genau 3 Artikel wählen (gewählt: 2).",
    );
    expect(pickIssue(config, [{ variantId: "a", quantity: 0 }])).toBe(
      "Bitte nur ganze Mengen wählen.",
    );
  });

  it("Bestand: wie oft sich die Box packen lässt", () => {
    const stock = new Map([
      ["a", 7],
      ["b", 2],
    ]);
    expect(
      boxStock(
        [
          { variantId: "a", quantity: 2 },
          { variantId: "b", quantity: 1 },
        ],
        stock,
      ),
    ).toBe(2);
    expect(boxStock([], stock)).toBe(0);
  });

  it("Texte und Monat", () => {
    expect(
      boxLabel([
        { variantId: "a", quantity: 2, title: "Espresso" },
        { variantId: "b", quantity: 1, title: "Decaf" },
      ]),
    ).toBe("2 × Espresso, 1 × Decaf");
    // 30.11., 23:30 UTC ist in Berlin schon Dezember
    expect(boxMonth(new Date("2026-11-30T23:30:00Z"))).toBe("2026-12");
    expect(describeMonth("2026-11")).toBe("November 2026");
  });
});
