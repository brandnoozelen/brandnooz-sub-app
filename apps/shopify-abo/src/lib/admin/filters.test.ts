import { describe, expect, it } from "vitest";
import { csvCell, filterQuery, parseAmount, parseFilter, toCsv } from "./filters";
import { adminUrl, dayLabel, monthLabel } from "./labels";

describe("Filter der Abo-Liste", () => {
  it("liest bekannte Werte und ignoriert unbekannte", () => {
    expect(
      parseFilter({
        q: " 123 ",
        status: "paused",
        anbieter: "gocardless",
        faellig: "7",
        am: "2027-05-21",
        pruefen: "1",
        probleme: "0",
        plan: "kein-uuid",
      }),
    ).toEqual({
      q: "123",
      status: "paused",
      provider: "gocardless",
      dueWithinDays: 7,
      dueOn: "2027-05-21",
      review: true,
    });
    expect(parseFilter({ status: "egal", faellig: "", anbieter: ["adyen", "x"] })).toEqual({
      provider: "adyen",
    });
  });

  it("baut den Query-String zurück", () => {
    const f = { q: "a b", status: "active" as const, dueWithinDays: 0, problem: true };
    expect(filterQuery(f)).toBe("q=a+b&status=active&faellig=0&probleme=1");
    expect(parseFilter(Object.fromEntries(new URLSearchParams(filterQuery(f))))).toEqual(f);
  });
});

describe("CSV", () => {
  it("setzt Anführungszeichen nur bei Bedarf und entschärft Formeln", () => {
    expect(csvCell("Box")).toBe("Box");
    expect(csvCell('Box "groß"; neu')).toBe('"Box ""groß""; neu"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(null)).toBe("");
  });

  it("hat BOM, Semikolon und CRLF", () => {
    expect(toCsv(["A", "B"], [[1, "x"]])).toBe("\uFEFFA;B\r\n1;x\r\n");
  });
});

describe("Eingaben und Anzeige", () => {
  it("liest Beträge in Euro", () => {
    expect(parseAmount("12,5")).toBe(1250);
    expect(parseAmount("12.50 €")).toBe(1250);
    expect(parseAmount("7")).toBe(700);
    expect(parseAmount("1,234")).toBeNull();
    expect(parseAmount("-1")).toBeNull();
  });

  it("Monat, Tag und Admin-Links", () => {
    expect(monthLabel("2027-05")).toBe("Mai 2027");
    expect(dayLabel("2027-05-21")).toBe("Fr., 21.05.2027");
    expect(adminUrl("bnz.myshopify.com", "gid://shopify/Order/77")).toBe(
      "https://admin.shopify.com/store/bnz/orders/77",
    );
    expect(adminUrl("bnz.myshopify.com", "gid://shopify/Product/1")).toBeNull();
  });
});
