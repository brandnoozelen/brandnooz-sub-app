/*
 * Zeilen-Eigenschaften, die der Produkt-Block (extensions/abo-block) in den Warenkorb legt. Mit „_“
 * beginnende Schlüssel blendet Shopify im Checkout aus; die übrigen sieht der Kunde und das Lager.
 * Der Block nutzt dieselben Schlüssel (assets/abo-auswahl.js) – bei Änderungen beide anpassen.
 */
export const PROPERTY = {
  /** Gewählte Startausgabe „JJJJ-MM“ */
  edition: "_bnz_ausgabe",
  /** Anzeige der Ausgabe, z. B. „Februar 2027“ */
  editionLabel: "Ausgabe",
  /** Geschenk-Abo: Geschenkmail an diese Adresse (optional) */
  giftEmail: "_bnz_geschenk_email",
  giftMessage: "Grußtext",
  giftFrom: "Von",
  /** Umzug (A9): Herkunft „rails:<id>“ an Vertrag und Position – legt die App selbst an */
  migration: "_bnz_umzug",
} as const;

export type Attributes = { key: string; value: string | null }[];

export function attribute(attrs: Attributes | undefined, key: string): string | null {
  const value = attrs?.find((a) => a.key === key)?.value?.trim();
  return value ? value : null;
}
