import { describe, expect, it } from "vitest";
import { checkFormToken, checkNotice, formToken, signNotice } from "./form-token";

const at = (iso: string) => new Date(iso);

describe("Formular-Token", () => {
  it("gilt für dieselbe Kennung im laufenden und vorigen Stundenfenster", () => {
    const t = formToken("s", "a.myshopify.com", "customer:1", at("2027-05-02T10:59:00Z"));
    expect(
      checkFormToken("s", "a.myshopify.com", "customer:1", t, at("2027-05-02T11:30:00Z")),
    ).toBe(true);
    expect(
      checkFormToken("s", "a.myshopify.com", "customer:1", t, at("2027-05-02T12:01:00Z")),
    ).toBe(false);
    expect(
      checkFormToken("s", "a.myshopify.com", "customer:2", t, at("2027-05-02T11:00:00Z")),
    ).toBe(false);
    expect(
      checkFormToken("s", "b.myshopify.com", "customer:1", t, at("2027-05-02T11:00:00Z")),
    ).toBe(false);
    expect(
      checkFormToken("s", "a.myshopify.com", "customer:1", "", at("2027-05-02T11:00:00Z")),
    ).toBe(false);
  });

  it("Hinweise sind signiert", () => {
    const sig = signNotice("s", "a", "Erledigt");
    expect(checkNotice("s", "a", "Erledigt", sig)).toBe(true);
    expect(checkNotice("s", "a", "Gefälscht", sig)).toBe(false);
  });
});
