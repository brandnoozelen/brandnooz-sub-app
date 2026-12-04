/*
 * Quelle: wawisys packages/db/src/catalog-rules.ts (Stand 03.12.2026), nur formatPrice.
 */

const euroFormat = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });

/** 1999 → „19,99 €“ */
export function formatPrice(cents: number): string {
  return euroFormat.format(cents / 100);
}
