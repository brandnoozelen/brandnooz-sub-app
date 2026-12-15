import {
  BILLING_PROVIDERS,
  CONTRACT_STATUSES,
  type ContractFilter,
  type ContractRow,
} from "@bnz-abo/db";
import { formatPrice } from "@bnz-abo/core";
import { z } from "zod";
import { PROVIDER_LABEL, STATUS_LABEL } from "./labels";

/*
 * Filter der Abo-Liste aus der URL (?q=…&status=…) und CSV-Export mit denselben Filtern.
 * Unbekannte Werte werden ignoriert statt zu einem Fehler zu führen (alte Links, Tippfehler).
 */

type Params = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const FILTER_KEYS = [
  "q",
  "status",
  "plan",
  "anbieter",
  "faellig",
  "am",
  "pruefen",
  "probleme",
];

export function parseFilter(params: Params): ContractFilter {
  const filter: ContractFilter = {};
  const q = one(params.q).trim().slice(0, 100);
  if (q) filter.q = q;
  const status = z.enum(CONTRACT_STATUSES).safeParse(one(params.status));
  if (status.success) filter.status = status.data;
  const plan = one(params.plan);
  if (UUID.test(plan)) filter.planId = plan;
  const provider = z.enum(BILLING_PROVIDERS).safeParse(one(params.anbieter));
  if (provider.success) filter.provider = provider.data;
  const due = z.coerce
    .number()
    .int()
    .min(0)
    .max(366)
    .safeParse(one(params.faellig) || "x");
  if (due.success) filter.dueWithinDays = due.data;
  const dueOn = one(params.am);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueOn)) filter.dueOn = dueOn;
  if (one(params.pruefen) === "1") filter.review = true;
  if (one(params.probleme) === "1") filter.problem = true;
  return filter;
}

/** Query-String zu einem Filter (für Links und den Export) */
export function filterQuery(filter: ContractFilter): string {
  const p = new URLSearchParams();
  if (filter.q) p.set("q", filter.q);
  if (filter.status) p.set("status", filter.status);
  if (filter.planId) p.set("plan", filter.planId);
  if (filter.provider) p.set("anbieter", filter.provider);
  if (filter.dueWithinDays !== undefined) p.set("faellig", String(filter.dueWithinDays));
  if (filter.dueOn) p.set("am", filter.dueOn);
  if (filter.review) p.set("pruefen", "1");
  if (filter.problem) p.set("probleme", "1");
  return p.toString();
}

/** Eine CSV-Zelle: Semikolon (Excel deutsch), Anführungszeichen verdoppelt, Formeln entschärft */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  // Ein Wert, der mit = + - @ beginnt, würde in Excel als Formel ausgeführt
  if (/^[=+\-@\t\r]/.test(s) && typeof value === "string") s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  // BOM, damit Excel Umlaute als UTF-8 liest
  return `\uFEFF${[header, ...rows].map((r) => r.map(csvCell).join(";")).join("\r\n")}\r\n`;
}

const isoDay = (d: Date | null) =>
  d ? d.toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }) : "";

export function contractsCsv(rows: ContractRow[]): string {
  return toCsv(
    [
      "Abo",
      "Status",
      "E-Mail",
      "Plan",
      "Positionen",
      "Abrechnung",
      "Stichtag",
      "Beginn",
      "Nächste Abbuchung",
      "Lieferungen",
      "Gekündigt am",
      "Endet nach Lieferung",
      "Kündigungsgrund",
      "Kündigung prüfen",
      "Zahlungsproblem",
    ],
    rows.map((r) => [
      r.number,
      STATUS_LABEL[r.status][0],
      r.email,
      r.planName,
      r.items,
      PROVIDER_LABEL[r.provider],
      r.billingFrom ?? "",
      isoDay(r.startedAt),
      isoDay(r.nextBillingAt),
      r.deliveries,
      isoDay(r.cancelledAt),
      r.endsAfterDelivery,
      r.cancelReason,
      r.openReview ? "ja" : "",
      r.problem ? "ja" : "",
    ]),
  );
}

/** Betrag in Cent aus einem Eingabefeld („12,50“, „12.50“, „12“); null bei Unsinn */
export function parseAmount(input: string): number | null {
  const s = input.trim().replace(/\s|€/g, "");
  if (!/^\d{1,6}([.,]\d{1,2})?$/.test(s)) return null;
  const [euro, cent = ""] = s.split(/[.,]/) as [string, string?];
  return Number(euro) * 100 + Number(cent.padEnd(2, "0"));
}

export const money = (cent: number) => formatPrice(cent);
