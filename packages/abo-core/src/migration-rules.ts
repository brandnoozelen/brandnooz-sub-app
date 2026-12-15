import {
  atBerlinDay,
  berlinDay,
  fixedDateAfter,
  nextDate,
  type GiftInfo,
  type PlanTerms,
} from "./subscription-rules.js";

/*
 * Umzug der Bestandsabos aus der Altplattform (A9). Reine Regeln ohne Datenbank und Shopify:
 * Export lesen (abos.csv, Format docs/umzug/Export-Altplattform-Vorlage.xlsx), jede Zeile prüfen und
 * in ein Abo der App übersetzen, Bericht für den Probelauf. Vorbild für Ablauf und Meldungen:
 * wawisys packages/db/src/queries/subscription-import.ts (Stand 03.12.2026); der Code ist neu.
 */

export const MAX_MIGRATION_ROWS = 5000;

/* ---- CSV (RFC 4180) ---- */

/** CSV lesen: Komma, Anführungszeichen mit "" als Escape, CRLF oder LF, BOM am Anfang */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

/** Spalten, ohne die eine Datei nicht gelesen wird */
export const REQUIRED_COLUMNS = [
  "legacy_subscription_id",
  "status",
  "duration",
  "prepaid",
  "starts_on",
  "cancelled_on",
  "reason_of_cancellation",
  "other_reason_text",
  "reactivatable",
  "internal_delivery",
  "edition_id",
  "edition_upgrade_id",
  "offer_id",
  "is_gift",
  "exclude_alcohol",
  "price_cents",
  "subscriber_price_cents",
  "allow_subscriber_discount",
  "currency",
  "number_of_contained_versions",
  "remaining_deliveries",
  "minimum_versions_quantity",
  "counted_orders",
  "next_charge_date",
  "boxes_skipped_current_year",
  "pending_surprise_items",
  "email",
  "first_name",
  "last_name",
  "phone",
  "ship_company",
  "ship_first_name",
  "ship_last_name",
  "ship_address1",
  "ship_address2",
  "ship_zip",
  "ship_city",
  "ship_country_code",
  "ship_phone",
  "bill_company",
  "bill_first_name",
  "bill_last_name",
  "bill_address1",
  "bill_address2",
  "bill_zip",
  "bill_city",
  "bill_country_code",
  "payment_provider",
  "payment_profile_status",
  "paypal_billing_agreement_id",
  "adyen_shopper_reference",
  "adyen_stored_payment_method_id",
  "adyen_payment_method_type",
  "gocardless_customer_id",
  "gocardless_mandate_id",
] as const;

export type LegacyColumn = (typeof REQUIRED_COLUMNS)[number];
export type LegacyRow = Record<LegacyColumn, string> & { row: number };

export type ReadResult = { ok: true; rows: LegacyRow[] } | { ok: false; message: string };

/** Datei lesen: Kopfzeile prüfen, Zeilen als Objekte (Zeilennummer wie in Excel, Kopf = 1) */
export function readLegacyFile(text: string): ReadResult {
  const table = parseCsv(text);
  if (table.length === 0) return { ok: false, message: "Die Datei ist leer." };
  const header = table[0]!.map((h) => h.trim().toLowerCase());
  const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0)
    return {
      ok: false,
      message: `Es fehlen Spalten: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? " …" : ""}. Bitte die Vorlage abos-vorlage.csv verwenden.`,
    };
  if (table.length - 1 > MAX_MIGRATION_ROWS)
    return {
      ok: false,
      message: `Höchstens ${MAX_MIGRATION_ROWS.toLocaleString("de-DE")} Abos je Datei – bitte aufteilen.`,
    };
  const index = new Map(header.map((h, i) => [h, i]));
  const rows = table.slice(1).map((cells, i) => {
    const row = { row: i + 2 } as LegacyRow;
    for (const c of REQUIRED_COLUMNS) row[c] = (cells[index.get(c)!] ?? "").trim();
    return row;
  });
  return { ok: true, rows };
}

/* ---- Zuordnung ---- */

/** Schlüssel der Box-Zuordnung: Edition, Upgrade, ohne Alkohol (zuordnung.sql, Abfrage 1) */
export const editionKey = (editionId: string, upgradeId: string, excludeAlcohol: boolean) =>
  `${editionId.trim()}:${upgradeId.trim()}:${excludeAlcohol ? "ohne-alkohol" : "mit-alkohol"}`;

export interface EditionTarget {
  variantGid: string;
  title: string;
  sku: string;
}

export interface OfferTarget {
  planId: string;
  terms: PlanTerms;
  isGift: boolean;
}

/* ---- Zeile → Abo ---- */

export type MigrationProvider = "shopify" | "adyen" | "gocardless" | "paypal_direct";

export type MigrationPaymentRef =
  | {
      provider: "adyen";
      shopperReference: string;
      storedPaymentMethodId: string;
      paymentMethodType?: string;
    }
  | { provider: "gocardless"; customerId: string | null; mandateId: string }
  | { provider: "paypal_direct"; billingAgreementId: string };

export interface MigrationAddress {
  firstName: string;
  lastName: string;
  company: string;
  address1: string;
  address2: string;
  zip: string;
  city: string;
  countryCode: "DE" | "AT";
  phone: string;
}

export interface MigrationItem {
  /** Herkunft „rails:<id>“ – derselbe Import legt das Abo nicht zweimal an */
  ref: string;
  legacyId: string;
  row: number;
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  shipping: MigrationAddress;
  billing: MigrationAddress | null;
  status: "active" | "cancelled";
  planId: string;
  terms: PlanTerms;
  line: EditionTarget & { quantity: number; basePrice: number };
  provider: MigrationProvider;
  paymentRef: MigrationPaymentRef | null;
  /** Weg A mit PayPal: Vereinbarung „B-…“, wird in Shopify als Zahlungsart angelegt */
  paypalAgreementId: string | null;
  startedAt: Date;
  /** Nächster Termin der Altplattform (Versand bzw. Abbuchung), 06:00 Berliner Zeit */
  nextShipmentAt: Date;
  /** Nächste Abbuchung durch die App; null = Abo endet nach den bezahlten Lieferungen */
  nextBillingAt: Date | null;
  deliveries: number;
  prepaidThrough: number | null;
  remainingPrepaid: number;
  endsAfterDelivery: number | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  giftInfo: GiftInfo | null;
  pauseYear: number;
  pausesInYear: number;
  warnings: string[];
}

export type RowResult =
  | { kind: "ok"; item: MigrationItem }
  | { kind: "skip"; row: number; legacyId: string; message: string }
  | { kind: "error"; row: number; legacyId: string; message: string };

export interface MigrationContext {
  editions: Map<string, EditionTarget>;
  offers: Map<string, OfferTarget>;
  /** Heute, Berliner Tag „JJJJ-MM-TT“ */
  today: string;
  /** PayPal über Shopify (Weg A, Vorgabe) oder direkt durch die App (Weg B) */
  paypalRoute: "shopify" | "paypal_direct";
}

/** Kündigungsgründe der Altplattform → Liste der App (Texte wie im Portal) */
export const LEGACY_REASONS: Record<string, string> = {
  financially_unfeasible: "Zu teuer",
  just_wanted_to_try_it: "Wollte nur testen",
  another_box_suited_me_better: "Andere Box passt besser",
  not_new_products: "Produkte nicht neu genug",
  less_variety_of_products: "Zu wenig Abwechslung",
  products: "Produkte",
  delivery_damage: "Lieferschaden",
  payment_issues: "Zahlungsprobleme",
  other_resons: "Anderer Grund",
  "payment discrepancies": "Zahlungsprobleme (automatisch)",
};

/** 06:00 Berliner Zeit, wie die festen Termine */
const MORNING = new Date("2026-01-01T05:00:00Z");

const bool = (v: string) => ["true", "1", "t", "ja", "yes"].includes(v.trim().toLowerCase());
const int = (v: string): number | null => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : null);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Ein Schritt im Takt des Abos (feste Termine oder Intervall) */
export function stepSchedule(
  terms: Pick<PlanTerms, "intervalUnit" | "intervalCount" | "fixed">,
  from: Date,
): Date {
  return terms.fixed
    ? fixedDateAfter(from, terms.fixed.days)
    : nextDate(from, terms.intervalUnit, terms.intervalCount);
}

/** Termine ab `first` (einschließlich), deren Berliner Tag spätestens `lastDay` ist */
export function datesUntil(
  terms: Pick<PlanTerms, "intervalUnit" | "intervalCount" | "fixed">,
  first: Date,
  lastDay: string,
): number {
  let n = 0;
  for (let d = first; berlinDay(d) <= lastDay && n < 600; d = stepSchedule(terms, d)) n++;
  return n;
}

function address(row: LegacyRow, prefix: "ship" | "bill"): MigrationAddress | null {
  const get = (k: string) => (row[`${prefix}_${k}` as LegacyColumn] ?? "").trim();
  if (!get("address1") && !get("zip") && !get("city")) return null;
  const country = get("country_code").toUpperCase() || "DE";
  return {
    firstName: get("first_name") || row.first_name,
    lastName: get("last_name") || row.last_name,
    company: get("company"),
    address1: get("address1"),
    address2: get("address2"),
    zip: get("zip"),
    city: get("city"),
    countryCode: country as "DE" | "AT",
    phone: prefix === "ship" ? get("phone") : "",
  };
}

/**
 * Eine Zeile prüfen und übersetzen. „skip“ = zieht bewusst nicht um (z. B. abgelaufene Kündigung),
 * „error“ = muss im Export oder in der Zuordnung korrigiert werden.
 */
export function migrateRow(row: LegacyRow, ctx: MigrationContext): RowResult {
  const legacyId = row.legacy_subscription_id;
  const error = (message: string): RowResult => ({
    kind: "error",
    row: row.row,
    legacyId,
    message,
  });
  const skip = (message: string): RowResult => ({ kind: "skip", row: row.row, legacyId, message });
  const warnings: string[] = [];

  if (!/^\d+$/.test(legacyId)) return error("Abo-ID fehlt oder ist keine Zahl.");
  if (row.status !== "running" && row.status !== "cancelled")
    return skip(`Status „${row.status || "leer"}“ zieht nicht um.`);
  if (bool(row.internal_delivery)) return skip("Interne Lieferung – zieht nicht um.");

  const email = row.email.trim().toLowerCase();
  if (!EMAIL.test(email)) return error("E-Mail fehlt oder ist ungültig.");
  if (row.currency && row.currency.toUpperCase() !== "EUR")
    return error("Nur Euro wird übernommen.");

  // Adresse
  const shipping = address(row, "ship");
  if (!shipping) return error("Lieferadresse fehlt.");
  if (!shipping.address1 || !shipping.zip || !shipping.city)
    return error("Lieferadresse unvollständig (Straße, PLZ, Ort).");
  if (!shipping.firstName && !shipping.lastName && !shipping.company)
    return error("Name in der Lieferadresse fehlt.");
  if (shipping.countryCode !== "DE" && shipping.countryCode !== "AT")
    return error(`Lieferland „${shipping.countryCode}“ – die App liefert nur nach DE und AT.`);
  const billing = address(row, "bill");
  if (billing && billing.countryCode.length !== 2)
    return error("Land der Rechnungsadresse ungültig.");

  // Zuordnung Box und Angebot
  const excludeAlcohol = bool(row.exclude_alcohol);
  const edition = ctx.editions.get(
    editionKey(row.edition_id, row.edition_upgrade_id, excludeAlcohol),
  );
  if (!edition)
    return error(
      `Keine Zuordnung für Box ${row.edition_id}${row.edition_upgrade_id ? ` mit Upgrade ${row.edition_upgrade_id}` : ""}${excludeAlcohol ? " ohne Alkohol" : ""}.`,
    );
  const offer = ctx.offers.get(row.offer_id.trim());
  if (!offer) return error(`Keine Zuordnung für Angebot ${row.offer_id || "(leer)"}.`);

  // Preis: Bestandspreis bleibt; Abonnentenpreis, wenn die Altplattform ihn gewährt
  const price = int(row.price_cents);
  const subscriberPrice = int(row.subscriber_price_cents);
  const basePrice =
    bool(row.allow_subscriber_discount) && subscriberPrice !== null ? subscriberPrice : price;
  if (basePrice === null || basePrice < 0 || basePrice > 100_000)
    return error("Preis fehlt oder ist ungültig (Cent).");

  // Zahlungsart
  const provider = row.payment_provider.trim().toLowerCase();
  if (row.payment_profile_status && row.payment_profile_status.toLowerCase() !== "active")
    return error(`Zahlungsprofil ist „${row.payment_profile_status}“, nicht aktiv.`);
  let billingProvider: MigrationProvider;
  let paymentRef: MigrationPaymentRef | null = null;
  let paypalAgreementId: string | null = null;
  if (provider === "paypal") {
    const id = row.paypal_billing_agreement_id;
    if (!/^B-[A-Z0-9]{6,30}$/.test(id))
      return error("PayPal-Vereinbarung (B-…) fehlt oder ungültig.");
    if (ctx.paypalRoute === "shopify") {
      billingProvider = "shopify";
      paypalAgreementId = id;
    } else {
      billingProvider = "paypal_direct";
      paymentRef = { provider: "paypal_direct", billingAgreementId: id };
    }
  } else if (provider === "adyen") {
    if (!row.adyen_shopper_reference || !row.adyen_stored_payment_method_id)
      return error("Adyen: shopperReference und storedPaymentMethodId sind Pflicht.");
    billingProvider = "adyen";
    paymentRef = {
      provider: "adyen",
      shopperReference: row.adyen_shopper_reference,
      storedPaymentMethodId: row.adyen_stored_payment_method_id,
      ...(row.adyen_payment_method_type
        ? { paymentMethodType: row.adyen_payment_method_type }
        : {}),
    };
  } else if (provider === "gocardless") {
    if (!/^MD[0-9A-Z]{4,}$/.test(row.gocardless_mandate_id))
      return error("GoCardless-Mandat (MD…) fehlt oder ungültig.");
    billingProvider = "gocardless";
    paymentRef = {
      provider: "gocardless",
      customerId: /^CU[0-9A-Z]{4,}$/.test(row.gocardless_customer_id)
        ? row.gocardless_customer_id
        : null,
      mandateId: row.gocardless_mandate_id,
    };
  } else return error(`Zahlungsart „${row.payment_provider || "leer"}“ unbekannt.`);

  // Bedingungen: Takt aus dem Plan, Bestandspreis ohne weiteren Rabatt, keine Einrichtung/Probezeit
  const counted = int(row.counted_orders) ?? 0;
  const minimum = int(row.minimum_versions_quantity) ?? 0;
  const prepaid = bool(row.prepaid);
  const limited = row.duration.trim().toLowerCase() === "limited";
  const contained = int(row.number_of_contained_versions);
  if (prepaid && !contained) return error("Prepaid ohne Anzahl enthaltener Boxen.");
  const terms: PlanTerms = {
    ...offer.terms,
    discount: { type: "none" },
    discountSteps: [],
    multiDiscount: null,
    setupFee: 0,
    trial: null,
    gift: null,
    minDeliveries: minimum > 0 ? minimum : null,
    prepaid: prepaid ? { deliveries: contained!, after: limited ? "end" : "continue" } : null,
  };

  // Termine
  if (!DAY.test(row.next_charge_date)) {
    if (row.status === "cancelled") return skip("Gekündigt, keine Lieferung mehr offen.");
    return error("Nächster Termin (next_charge_date) fehlt.");
  }
  const nextShipmentAt = atBerlinDay(row.next_charge_date, MORNING);
  if (!nextShipmentAt) return error("Nächster Termin ist kein gültiges Datum.");
  if (row.next_charge_date < ctx.today)
    return error(
      `Nächster Termin ${row.next_charge_date} liegt in der Vergangenheit – bitte einen aktuellen Export verwenden.`,
    );
  const startedAt =
    (DAY.test(row.starts_on) && atBerlinDay(row.starts_on, MORNING)) || nextShipmentAt;

  let nextBillingAt: Date | null = nextShipmentAt;
  let prepaidThrough: number | null = null;
  let remainingPrepaid = 0;
  let endsAfterDelivery: number | null = null;
  if (prepaid) {
    prepaidThrough = contained!;
    remainingPrepaid = int(row.remaining_deliveries) ?? 0;
    if (remainingPrepaid > contained!) return error("Mehr Restlieferungen als enthaltene Boxen.");
    if (limited) {
      if (remainingPrepaid === 0) return skip("Prepaid aufgebraucht – zieht nicht um.");
      endsAfterDelivery = contained!;
      nextBillingAt = null;
    } else {
      for (let i = 0; i < remainingPrepaid; i++)
        nextBillingAt = stepSchedule(terms, nextBillingAt!);
    }
    if (remainingPrepaid > 0)
      warnings.push(
        `Prepaid: ${remainingPrepaid} bezahlte Box(en) offen – Versand ohne Abbuchung (Entscheidung 47).`,
      );
  }

  let cancelledAt: Date | null = null;
  let cancelReason: string | null = null;
  if (row.status === "cancelled") {
    const endDay = DAY.test(row.cancelled_on) ? row.cancelled_on : null;
    if (!endDay && minimum <= counted) return skip("Gekündigt ohne Enddatum – zieht nicht um.");
    // Lieferungen bis zum Kündigungstermin, mindestens die Mindestlaufzeit
    const untilEnd = endDay ? datesUntil(terms, nextShipmentAt, endDay) : 0;
    const ends = Math.max(minimum, counted + untilEnd, prepaidThrough ?? 0);
    if (ends <= Math.max(counted, prepaidThrough ?? 0))
      return skip(
        bool(row.reactivatable)
          ? "Gekündigt, nur noch wieder aktivierbar – zieht nicht um (offen, Entscheidung 47)."
          : "Gekündigt, keine Lieferung mehr offen.",
      );
    endsAfterDelivery = endsAfterDelivery === null ? ends : Math.min(endsAfterDelivery, ends);
    cancelledAt = endDay ? atBerlinDay(endDay, MORNING) : null;
    const label = LEGACY_REASONS[row.reason_of_cancellation] ?? null;
    const text = row.other_reason_text.slice(0, 300);
    cancelReason = label ? (text ? `${label}: ${text}` : label) : text || null;
  }

  const gift = bool(row.is_gift) || offer.isGift;
  if (gift && !limited && !prepaid) warnings.push("Geschenk ohne Prepaid – bitte prüfen.");
  if ((int(row.pending_surprise_items) ?? 0) > 0)
    warnings.push("Offene Überraschungsboxen – ziehen nicht mit um.");

  return {
    kind: "ok",
    item: {
      ref: `rails:${legacyId}`,
      legacyId,
      row: row.row,
      email,
      firstName: row.first_name,
      lastName: row.last_name,
      phone: row.phone,
      shipping,
      billing,
      status: row.status === "cancelled" ? "cancelled" : "active",
      planId: offer.planId,
      terms,
      line: { ...edition, quantity: 1, basePrice },
      provider: billingProvider,
      paymentRef,
      paypalAgreementId,
      startedAt,
      nextShipmentAt,
      nextBillingAt,
      deliveries: counted,
      prepaidThrough,
      remainingPrepaid,
      endsAfterDelivery,
      cancelledAt,
      cancelReason,
      giftInfo: gift ? { recipientEmail: null, message: "", from: "" } : null,
      pauseYear: Number(ctx.today.slice(0, 4)),
      pausesInYear: Math.min(int(row.boxes_skipped_current_year) ?? 0, 99),
      warnings,
    },
  };
}

/* ---- Bericht ---- */

export interface MigrationProblem {
  row: number;
  legacyId: string;
  message: string;
}

export interface MigrationReport {
  rows: number;
  ok: number;
  skipped: number;
  errors: number;
  /** Anzahl je Abrechnungsweg und Status, z. B. { "gocardless:active": 12 } */
  byGroup: Record<string, number>;
  /** Summe der Preise der nächsten Lieferung (Cent) – für den Abgleich mit der Altplattform */
  amount: number;
  /** Nächste Termine je Tag „JJJJ-MM-TT“ */
  byNextDay: Record<string, number>;
  problems: MigrationProblem[];
  skips: MigrationProblem[];
  warnings: MigrationProblem[];
}

/** Ganze Datei prüfen; doppelte Abo-IDs sind Fehler */
export function migrateRows(
  rows: LegacyRow[],
  ctx: MigrationContext,
): { items: MigrationItem[]; report: MigrationReport } {
  const report: MigrationReport = {
    rows: rows.length,
    ok: 0,
    skipped: 0,
    errors: 0,
    byGroup: {},
    amount: 0,
    byNextDay: {},
    problems: [],
    skips: [],
    warnings: [],
  };
  const seen = new Set<string>();
  const items: MigrationItem[] = [];
  for (const row of rows) {
    if (seen.has(row.legacy_subscription_id)) {
      report.errors++;
      report.problems.push({
        row: row.row,
        legacyId: row.legacy_subscription_id,
        message: "Abo-ID doppelt in der Datei.",
      });
      continue;
    }
    seen.add(row.legacy_subscription_id);
    const r = migrateRow(row, ctx);
    if (r.kind === "error") {
      report.errors++;
      report.problems.push({ row: r.row, legacyId: r.legacyId, message: r.message });
    } else if (r.kind === "skip") {
      report.skipped++;
      report.skips.push({ row: r.row, legacyId: r.legacyId, message: r.message });
    } else {
      const { item } = r;
      items.push(item);
      report.ok++;
      const group = `${item.provider}:${item.status}`;
      report.byGroup[group] = (report.byGroup[group] ?? 0) + 1;
      if (item.nextBillingAt) {
        report.amount += item.line.basePrice * item.line.quantity;
        const day = berlinDay(item.nextBillingAt);
        report.byNextDay[day] = (report.byNextDay[day] ?? 0) + 1;
      }
      for (const message of item.warnings)
        report.warnings.push({ row: item.row, legacyId: item.legacyId, message });
    }
  }
  return { items, report };
}

/* ---- Zuordnungsdateien ---- */

export interface MappingProblem {
  row: number;
  message: string;
}

const column = (header: string[], name: string) => header.indexOf(name);

/**
 * zuordnung-varianten.csv: edition_id, edition_upgrade_id, exclude_alcohol, shopify_variant_gid
 * (Pflicht) und optional sku, ziel_produkt/ziel_variante als Titel.
 */
export function readEditionMapping(text: string): {
  entries: { key: string; target: EditionTarget }[];
  problems: MappingProblem[];
} {
  const table = parseCsv(text);
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const problems: MappingProblem[] = [];
  const need = ["edition_id", "edition_upgrade_id", "exclude_alcohol", "shopify_variant_gid"];
  const missing = need.filter((n) => column(header, n) < 0);
  if (missing.length)
    return {
      entries: [],
      problems: [{ row: 1, message: `Es fehlen Spalten: ${missing.join(", ")}` }],
    };
  const get = (cells: string[], name: string) => {
    const i = column(header, name);
    return i < 0 ? "" : (cells[i] ?? "").trim();
  };
  const entries: { key: string; target: EditionTarget }[] = [];
  table.slice(1).forEach((cells, i) => {
    const gid = get(cells, "shopify_variant_gid");
    if (!gid) return; // noch nicht zugeordnet: kein Fehler, der Probelauf meldet die Abos
    if (!/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(gid)) {
      problems.push({ row: i + 2, message: `Variante „${gid}“ ist keine Shopify-GID.` });
      return;
    }
    const title =
      [get(cells, "ziel_produkt"), get(cells, "ziel_variante")].filter(Boolean).join(" – ") ||
      get(cells, "edition_name") ||
      gid;
    entries.push({
      key: editionKey(
        get(cells, "edition_id"),
        get(cells, "edition_upgrade_id"),
        bool(get(cells, "exclude_alcohol")),
      ),
      target: { variantGid: gid, title, sku: get(cells, "sku") },
    });
  });
  return { entries, problems };
}

/** zuordnung-plaene.csv: offer_id und app_plan_id (UUID) oder shopify_selling_plan_gid */
export function readOfferMapping(text: string): {
  entries: { offerId: string; planId: string | null; sellingPlanGid: string | null }[];
  problems: MappingProblem[];
} {
  const table = parseCsv(text);
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  if (column(header, "offer_id") < 0)
    return { entries: [], problems: [{ row: 1, message: "Es fehlt die Spalte offer_id." }] };
  const get = (cells: string[], name: string) => {
    const i = column(header, name);
    return i < 0 ? "" : (cells[i] ?? "").trim();
  };
  const problems: MappingProblem[] = [];
  const entries: { offerId: string; planId: string | null; sellingPlanGid: string | null }[] = [];
  table.slice(1).forEach((cells, i) => {
    const offerId = get(cells, "offer_id");
    const planId = get(cells, "app_plan_id") || null;
    const sellingPlanGid = get(cells, "shopify_selling_plan_gid") || null;
    if (!offerId || (!planId && !sellingPlanGid)) return;
    if (planId && !/^[0-9a-f-]{36}$/i.test(planId)) {
      problems.push({ row: i + 2, message: `app_plan_id „${planId}“ ist keine Plan-ID der App.` });
      return;
    }
    if (sellingPlanGid && !/^gid:\/\/shopify\/SellingPlan\/\d+$/.test(sellingPlanGid)) {
      problems.push({ row: i + 2, message: `„${sellingPlanGid}“ ist keine Selling-Plan-GID.` });
      return;
    }
    entries.push({ offerId, planId, sellingPlanGid });
  });
  return { entries, problems };
}
