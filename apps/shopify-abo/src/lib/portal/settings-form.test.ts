import { describe, expect, it } from "vitest";
import { parsePortalSettings } from "./settings-form";

const form = (values: Record<string, string>) => (name: string) => values[name] ?? "";

describe("Einstellungen Kundenportal", () => {
  it("übernimmt Werte; nicht unterstützte Aktionen bleiben wie gespeichert", () => {
    expect(
      parsePortalSettings(
        form({
          pauseLimitPerYear: "3",
          pauseNote: "  Box kommt später ",
          alertEmail: "abo@brandnooz.de",
        }),
        ["changeAddress"],
        ["pause", "swap"],
      ),
    ).toEqual({
      ok: true,
      data: {
        pauseLimitPerYear: 3,
        pauseNote: "Box kommt später",
        alertEmail: "abo@brandnooz.de",
        customerActions: ["swap", "changeAddress"],
      },
    });
  });

  it("Fehler auf Deutsch", () => {
    expect(parsePortalSettings(form({ pauseLimitPerYear: "13", alertEmail: "x" }), [], [])).toEqual(
      {
        ok: false,
        fieldErrors: {
          pauseLimitPerYear: "Höchstens 12.",
          alertEmail: "Bitte eine gültige E-Mail-Adresse angeben.",
        },
      },
    );
    const empty = parsePortalSettings(form({}), [], []);
    expect(empty.ok ? null : empty.fieldErrors.pauseLimitPerYear).toBe("Bitte eine Zahl eingeben.");
  });
});
