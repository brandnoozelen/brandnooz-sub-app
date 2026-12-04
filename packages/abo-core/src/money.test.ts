import { describe, expect, it } from "vitest";
import { formatPrice, parsePrice } from "./money.js";

describe("money", () => {
  it.each([
    ["19,99", 1999],
    ["19.99", 1999],
    ["1.299,00 €", 129900],
    ["1.299", 129900],
    ["0", 0],
    ["2,5", 250],
  ])("parsePrice(%s) = %d", (input, cents) => expect(parsePrice(input)).toBe(cents));

  it.each(["", "abc", "1,999", "-1"])("parsePrice(%s) = null", (input) =>
    expect(parsePrice(input)).toBeNull(),
  );

  it("formatPrice", () => expect(formatPrice(1999)).toMatch(/^19,99\s€$/));
});
