import { describe, expect, it } from "vitest";
import { addWorkingDays, easterSunday, holidays, isWorkingDay } from "./calendar.js";

describe("Feiertage", () => {
  it("Ostern und bewegliche Feiertage", () => {
    expect(easterSunday(2026)).toBe("2026-04-05");
    expect(easterSunday(2027)).toBe("2027-03-28");
    const de = holidays(2027);
    expect([...de.keys()]).toEqual(
      expect.arrayContaining(["2027-03-26", "2027-03-29", "2027-05-06", "2027-05-17"]),
    );
    expect(de.has("2027-05-27")).toBe(false);
    expect(holidays(2027, "DE-BY").get("2027-05-27")).toBe("Fronleichnam");
  });

  it("regionale Feiertage", () => {
    expect(holidays(2026, "DE-HH").has("2026-10-31")).toBe(true);
    expect(holidays(2026, "DE-NW").has("2026-10-31")).toBe(false);
    expect(holidays(2026, "DE-SN").get("2026-11-18")).toBe("Buß- und Bettag");
    expect(holidays(2027, "DE-SN").has("2027-11-17")).toBe(true);
  });

  it("Werktage ohne Wochenende und Feiertage", () => {
    expect(isWorkingDay("2026-12-25")).toBe(false);
    expect(isWorkingDay("2026-12-24")).toBe(true);
    expect(isWorkingDay("2026-12-12")).toBe(false);
    // Konzept §10.6: Erstbestellung 17. März → 7 Werktage später der 26. März
    expect(addWorkingDays("2026-03-17", 7)).toBe("2026-03-26");
    // über Weihnachten
    expect(addWorkingDays("2026-12-17", 7)).toBe("2026-12-29");
    expect(addWorkingDays("2026-12-17", 0)).toBe("2026-12-17");
  });
});
