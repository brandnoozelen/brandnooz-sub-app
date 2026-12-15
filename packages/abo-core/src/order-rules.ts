/*
 * Brandnooz-Module (A8): Bestell-Tags für easyDHL und Cool-Gutscheine. Neu in der Abo-App (kein
 * Vorbild in wawisys). Reine Regeln ohne Datenbank und Shopify.
 */

/** easyDHL druckt nur Bestellungen mit diesem Tag (fest, die Regeln in easyDHL hängen daran) */
export const PAYMENT_OK = "payment-ok";

/** Woher ein Kundenmerkmal kommt: Kunden-Tag und/oder Metafeld „namespace.key“ (wahr = true/1/ja) */
export interface CustomerFlagSource {
  customerTag: string;
  metafield: string;
}

/** Tag-Namen je Merkmal; leer = Tag aus */
export interface OrderTagSettings {
  /**
   * Abo-App (Go-live auf brandnooz-de): Bestell-Tags überhaupt setzen. Vorgabe aus, damit die App
   * nach der Installation laufende Bestellungen (easyDHL) nicht verändert, bevor die Regeln stehen.
   */
  enabled: boolean;
  newCustomer: string;
  prime: string;
  alcohol: string;
  subscriber: string;
  gift: string;
  primeSource: CustomerFlagSource;
  alcoholSource: CustomerFlagSource;
}

export const DEFAULT_ORDER_TAGS: OrderTagSettings = {
  enabled: false,
  newCustomer: "Neukunde",
  prime: "Prime",
  alcohol: "Alkohol",
  subscriber: "Abonnent",
  gift: "Geschenk",
  primeSource: { customerTag: "prime", metafield: "" },
  alcoholSource: { customerTag: "alkohol", metafield: "" },
};

export interface OrderFacts {
  cancelled: boolean;
  /** Shopify: displayFinancialStatus PAID (auch 0-€-Bestellungen) */
  paid: boolean;
  /** Bestellungen des Kunden inkl. dieser; null ohne Kunde */
  customerOrders: number | null;
  customerTags: string[];
  /** Werte der Metafelder aus den Einstellungen, Schlüssel „namespace.key“ */
  metafields: Record<string, string | null>;
  /** Abo-Position in der Bestellung, Lieferung eines Abos oder Kunde mit laufendem Abo */
  subscriber: boolean;
  /** Geschenk-Abo (Plan oder Vertrag) */
  gift: boolean;
  existingTags: string[];
}

const METAFIELD = /^[A-Za-z0-9_-]{2,64}\.[A-Za-z0-9_-]{1,64}$/;
export const isMetafieldKey = (value: string) => METAFIELD.test(value);

const truthy = (v: string | null | undefined) =>
  v !== null && v !== undefined && ["true", "1", "ja", "yes"].includes(v.trim().toLowerCase());

/** Hat der Kunde das Merkmal (Tag ohne Groß-/Kleinschreibung oder wahres Metafeld)? */
export function hasFlag(facts: OrderFacts, source: CustomerFlagSource): boolean {
  const tag = source.customerTag.trim().toLowerCase();
  if (tag && facts.customerTags.some((t) => t.trim().toLowerCase() === tag)) return true;
  return source.metafield !== "" && truthy(facts.metafields[source.metafield]);
}

/**
 * Tags, die an die Bestellung kommen (nur die fehlenden). Stornierte Bestellungen bekommen keine.
 * Tags werden nie entfernt – easyDHL und das Lager verlassen sich auf einmal gesetzte Tags.
 */
export function orderTags(facts: OrderFacts, s: OrderTagSettings): string[] {
  if (facts.cancelled) return [];
  const wanted: string[] = [];
  const add = (tag: string, when: boolean) => {
    if (when && tag.trim()) wanted.push(tag.trim());
  };
  add(s.newCustomer, facts.customerOrders !== null && facts.customerOrders <= 1);
  add(s.prime, hasFlag(facts, s.primeSource));
  add(s.alcohol, hasFlag(facts, s.alcoholSource));
  add(s.subscriber, facts.subscriber);
  add(s.gift, facts.gift);
  add(PAYMENT_OK, facts.paid);
  const have = new Set(facts.existingTags.map((t) => t.trim().toLowerCase()));
  return [...new Set(wanted)].filter((t) => !have.has(t.toLowerCase()));
}

/** Eingaben prüfen: deutsche Meldungen je Feld */
export function checkOrderTagSettings(s: OrderTagSettings): Record<string, string> {
  const errors: Record<string, string> = {};
  const names = ["newCustomer", "prime", "alcohol", "subscriber", "gift"] as const;
  for (const key of names) {
    const v = s[key];
    if (v.length > 40) errors[key] = "Höchstens 40 Zeichen.";
    else if (/,/.test(v)) errors[key] = "Ohne Komma – Shopify trennt Tags damit.";
    else if (v.trim().toLowerCase() === PAYMENT_OK)
      errors[key] = "payment-ok setzt die App selbst.";
  }
  for (const [key, src] of [
    ["primeSource", s.primeSource],
    ["alcoholSource", s.alcoholSource],
  ] as const) {
    if (src.metafield && !isMetafieldKey(src.metafield))
      errors[`${key}.metafield`] = "Format: namespace.key, z. B. custom.prime";
    if (src.customerTag.length > 40) errors[`${key}.customerTag`] = "Höchstens 40 Zeichen.";
  }
  return errors;
}

/* ---- Cool ---- */

export interface CoolSettings {
  /** Kollektion der Cool Boxen – nur darauf gilt ein Gutschein; null = noch nicht eingerichtet */
  collectionGid: string | null;
  /** Wert eines Gutscheins in Cent (eine Cool Box ohne Produktkosten); null = noch nicht festgelegt */
  voucherValue: number | null;
  validityYears: number;
  /** Anfang jedes Codes, z. B. COOL */
  prefix: string;
  /** Mit anderen Produktrabatten kombinierbar – nötig, damit mehrere Gutscheine in eine Bestellung passen */
  combinesWithProduct: boolean;
  combinesWithOrder: boolean;
  combinesWithShipping: boolean;
}

export const DEFAULT_COOL: CoolSettings = {
  collectionGid: null,
  voucherValue: null,
  validityYears: 3,
  prefix: "COOL",
  combinesWithProduct: true,
  combinesWithOrder: false,
  combinesWithShipping: true,
};

/** Fehlt etwas, um Gutscheine in Shopify anzulegen? Deutsche Meldung oder null */
export function coolReady(s: CoolSettings): string | null {
  if (!s.collectionGid) return "Kollektion der Cool Boxen fehlt (Einstellungen → Cool).";
  if (!s.voucherValue) return "Wert je Gutschein fehlt (Einstellungen → Cool).";
  return null;
}

export function checkCoolSettings(s: CoolSettings): Record<string, string> {
  const errors: Record<string, string> = {};
  if (s.collectionGid !== null && !/^gid:\/\/shopify\/Collection\/\d+$/.test(s.collectionGid))
    errors.collectionGid = "Bitte eine Kollektion auswählen.";
  if (s.voucherValue !== null && (s.voucherValue < 100 || s.voucherValue > 50_000))
    errors.voucherValue = "Zwischen 1 € und 500 €.";
  if (!Number.isInteger(s.validityYears) || s.validityYears < 1 || s.validityYears > 5)
    errors.validityYears = "1 bis 5 Jahre.";
  if (!/^[A-Z0-9]{2,10}$/.test(s.prefix)) errors.prefix = "2–10 Großbuchstaben oder Ziffern.";
  return errors;
}

/** Ohne 0/O, 1/I/L – Codes werden abgetippt */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** Gutscheincode „COOL-XXXX-XXXX“ aus Zufallsbytes (mindestens 8) */
export function voucherCode(prefix: string, random: Uint8Array): string {
  if (random.length < 8) throw new Error("Zu wenig Zufall für einen Code");
  const chars = Array.from(random.slice(0, 8), (b) => ALPHABET[b % ALPHABET.length]).join("");
  return `${prefix}-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** Ablauf: so viele Jahre nach dem Kauf, Ende des Tages (22:59:59 UTC = 23:59:59 Berlin im Winter) */
export function voucherExpiry(purchasedAt: Date, years: number): Date {
  const d = new Date(purchasedAt);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  d.setUTCHours(22, 59, 59, 0);
  return d;
}

/** Anzahl Gutscheine einer Bestellung: je Cool-Paket-Variante Menge × Boxen im Paket */
export function vouchersForOrder(
  lines: { variantGid: string | null; quantity: number }[],
  packages: Map<string, number>,
): number {
  return lines.reduce(
    (sum, l) => sum + (l.variantGid ? (packages.get(l.variantGid) ?? 0) * l.quantity : 0),
    0,
  );
}
