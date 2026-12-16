import type { BillingProvider, ContractStatus } from "@bnz-abo/db";

/*
 * Texte im Admin (A7): Status, Anbieter, Verlauf. Quelle: wawisys apps/admin/src/app/(app)/abos/
 * labels.ts (Stand 03.12.2026). Abo-App: Polaris-Töne statt CSS-Klassen, Anbieter und Ereignisse
 * der Abo-App.
 */

export type Tone = "success" | "info" | "warning" | "critical" | "neutral";

export const STATUS_LABEL: Record<ContractStatus, [string, Tone]> = {
  active: ["Aktiv", "success"],
  paused: ["Pausiert", "warning"],
  cancelled: ["Gekündigt", "info"],
  ended: ["Beendet", "neutral"],
  failed: ["Zahlung gescheitert", "critical"],
};

export const PROVIDER_LABEL: Record<BillingProvider, string> = {
  shopify: "Shopify (Weg A)",
  adyen: "Adyen",
  gocardless: "GoCardless",
  paypal_direct: "PayPal direkt",
};

export const CYCLE_LABEL: Record<string, [string, Tone]> = {
  scheduled: ["Geplant", "info"],
  charging: ["Wird abgebucht", "info"],
  paid: ["Bezahlt", "success"],
  failed: ["Fehlgeschlagen", "critical"],
  skipped: ["Ausgelassen", "neutral"],
};

export const MAIL_STATUS_LABEL: Record<string, [string, Tone]> = {
  pending: ["Wartet auf Versand", "warning"],
  sent: ["Verschickt", "success"],
  skipped: ["Nicht verschickt", "neutral"],
  failed: ["Versand fehlgeschlagen", "critical"],
};

export const ACTOR_LABEL: Record<string, string> = {
  merchant: "Shop",
  customer: "Kunde",
  system: "System",
  import: "Umzug",
};

const EVENT_LABEL: Record<string, string> = {
  created: "Abo abgeschlossen",
  imported: "Aus der Altplattform übernommen",
  activated: "Abrechnung durch die App aktiviert",
  paused: "Pausiert",
  resumed: "Fortgesetzt",
  rescheduled: "Termin verschoben",
  skipped: "Lieferung ausgelassen",
  cancelled: "Gekündigt",
  cancellation_rejected: "Kündigung abgelehnt",
  ended: "Beendet",
  failed: "Zahlung endgültig gescheitert",
  charged: "Abgebucht",
  paid: "Bezahlt",
  payment_failed: "Abbuchung fehlgeschlagen",
  chargeback: "Rücklastschrift / Chargeback",
  retention_accepted: "Rückhalteangebot angenommen",
  retry_now: "Abbuchung sofort wiederholt",
  refund_requested: "Erstattung beauftragt",
  refunded: "Erstattet",
  refund_failed: "Erstattung gescheitert",
  payment_update_requested: "Mail zum Ändern der Zahlungsart angefordert",
  order_created: "Bestellung in Shopify angelegt",
  address_changed: "Lieferadresse geändert",
  prepaid_switched: "Nach Prepaid auf monatlich umgestellt",
  redacted: "Kundendaten gelöscht (DSGVO)",
};

export const eventLabel = (type: string) => EVENT_LABEL[type] ?? type;

/** Datum und Uhrzeit in Berliner Zeit */
export const dateTime = (d: Date) =>
  d.toLocaleString("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Berlin",
  });

export const dateOnly = (d: Date) =>
  d.toLocaleDateString("de-DE", { dateStyle: "medium", timeZone: "Europe/Berlin" });

/** „2027-05“ → „Mai 2027“ */
export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("de-DE", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** „2027-05-21“ → „Fr., 21.05.2027“ */
export function dayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("de-DE", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });
}

export const percent = (v: number | null) =>
  v === null ? "–" : `${(v * 100).toLocaleString("de-DE", { maximumFractionDigits: 1 })} %`;

/** Shopify-Admin-Link zu einer GID (Kunde, Bestellung, Abo-Vertrag) */
export function adminUrl(shop: string, gid: string | null): string | null {
  if (!gid) return null;
  const m = /^gid:\/\/shopify\/(Customer|Order|SubscriptionContract)\/(\d+)$/.exec(gid);
  if (!m) return null;
  const store = shop.replace(/\.myshopify\.com$/, "");
  const path =
    m[1] === "Customer" ? "customers" : m[1] === "Order" ? "orders" : "subscription_contracts";
  return `https://admin.shopify.com/store/${store}/${path}/${m[2]}`;
}
