/*
 * Quelle: wawisys packages/db/src/catalog-rules.ts (Stand 03.12.2026), nur parsePrice und formatPrice.
 */

const euroFormat = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });

/** 1999 → „19,99 €“ */
export function formatPrice(cents: number): string {
  return euroFormat.format(cents / 100);
}

/** „19,99“, „19.99“, „1.299,00 €“ → Cent; null bei ungültiger Eingabe */
export function parsePrice(input: string): number | null {
  let value = input.trim().replace(/\s|€/g, "");
  if (value === "") return null;
  if (value.includes(",")) {
    value = value.replace(/\./g, "").replace(",", ".");
  } else if (/\.\d{3}(\.|$)/.test(value)) {
    value = value.replace(/\./g, "");
  }
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const [euros, cents = ""] = value.split(".");
  const result = Number(euros) * 100 + Number(cents.padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : null;
}
