import { appBills } from "./billing-rules.js";
import { formatPrice } from "./money.js";
import { parseCsv } from "./migration-rules.js";
import { berlinDay } from "./subscription-rules.js";

/*
 * Täglicher Abgleich (A10, Konzept §5 „Täglicher Abgleich und Warnungen“, §6 Schritt 6): App ↔
 * Shopify ↔ Adyen/GoCardless/PayPal. Reine Regeln ohne Datenbank und Netz: Der Job lädt die Stände
 * und bekommt hier die Abweichungen als Liste. Der Abgleich ändert nichts – er meldet nur
 * (Entscheidung 49). Außerdem der Trockenlauf am 21. vor dem Stichtag (Konzept §8 Schritt 6).
 * Neu für die Abo-App, kein Vorbild in wawisys.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export type ReconcileProvider = "shopify" | "adyen" | "gocardless" | "paypal_direct";

export interface ReconcileContract {
  id: string;
  number: number;
  status: "active" | "paused" | "cancelled" | "ended" | "failed";
  billingProvider: ReconcileProvider;
  billingFrom: string | null;
  nextBillingAt: Date | null;
  shopifyContractGid: string | null;
}

export interface ReconcileCycle {
  contractId: string;
  cycle: number;
  status: "scheduled" | "charging" | "paid" | "failed" | "skipped";
  dueAt: Date;
  amount: number;
  providerPaymentId: string | null;
  shopifyOrderGid: string | null;
  paidAt: Date | null;
  orderSyncedAt: Date | null;
  chargedBackAt: Date | null;
}

/** Stand eines Vertrags in Shopify (nur die Verträge dieser App) */
export interface ShopifyContractState {
  gid: string;
  status: string;
  /** ISO-Zeitpunkt aus Shopify */
  nextBillingDate: string | null;
}

/** Stand einer Bestellung in Shopify */
export interface ShopifyOrderState {
  gid: string;
  financialStatus: string | null;
  tags: string[];
  cancelled: boolean;
}

/** Zahlung beim Anbieter, wie die App sie nachfragen kann */
export interface ProviderPayment {
  paymentId: string;
  /** Idempotenz-Schlüssel „<contractId>:<cycle>:<attempt>“, wenn der Anbieter ihn mitliefert */
  key: string | null;
  status: "paid" | "pending" | "failed" | "chargeback";
  /** Cent; null, wenn der Anbieter ihn nicht liefert */
  amount: number | null;
}

export type FindingCode =
  | "abbuchung_vor_stichtag"
  | "doppelt_bezahlt"
  | "zahlung_haengt"
  | "zyklus_ueberfaellig"
  | "termin_ueberfaellig"
  | "kein_termin"
  | "bezahlt_ohne_bestellung"
  | "bestellung_unbezahlt"
  | "shopify_vertrag_fehlt"
  | "shopify_vertrag_unbekannt"
  | "shopify_status"
  | "shopify_termin"
  | "bestellung_ohne_payment_ok"
  | "bestellung_nicht_bezahlt"
  | "anbieter_bezahlt"
  | "anbieter_fehlgeschlagen"
  | "anbieter_ruecklastschrift"
  | "anbieter_betrag"
  | "anbieter_fehlt"
  | "anbieter_unbekannt";

export type FindingLevel = "fehler" | "warnung";

export interface Finding {
  code: FindingCode;
  level: FindingLevel;
  contractId: string | null;
  /** Abo-Nummer für die Anzeige */
  number: number | null;
  cycle: number | null;
  message: string;
}

/** Bezeichnung und Gewicht je Art; Fehler = Geld oder Regel 2 betroffen */
export const FINDING_KINDS: Record<FindingCode, { level: FindingLevel; label: string }> = {
  abbuchung_vor_stichtag: { level: "fehler", label: "Abbuchung vor dem Stichtag (Regel 2)" },
  doppelt_bezahlt: { level: "fehler", label: "Zwei bezahlte Abbuchungen am selben Tag" },
  zahlung_haengt: { level: "warnung", label: "Abbuchung ohne Ergebnis" },
  zyklus_ueberfaellig: { level: "warnung", label: "Fällige Abbuchung nicht gestartet" },
  termin_ueberfaellig: { level: "warnung", label: "Termin verstrichen, keine Abbuchung angelegt" },
  kein_termin: { level: "warnung", label: "Aktives Abo ohne nächsten Termin" },
  bezahlt_ohne_bestellung: { level: "warnung", label: "Bezahlt, aber keine Bestellung" },
  bestellung_unbezahlt: { level: "warnung", label: "Bestellung bleibt unbezahlt" },
  shopify_vertrag_fehlt: { level: "fehler", label: "Vertrag fehlt in Shopify" },
  shopify_vertrag_unbekannt: { level: "warnung", label: "Vertrag in Shopify, nicht in der App" },
  shopify_status: { level: "warnung", label: "Status weicht von Shopify ab" },
  shopify_termin: { level: "warnung", label: "Nächster Termin weicht von Shopify ab" },
  bestellung_ohne_payment_ok: { level: "fehler", label: "Bezahlt, aber ohne Tag payment-ok" },
  bestellung_nicht_bezahlt: { level: "fehler", label: "Bezahlt in der App, offen in Shopify" },
  anbieter_bezahlt: { level: "fehler", label: "Anbieter: bezahlt, App: nicht bezahlt" },
  anbieter_fehlgeschlagen: { level: "fehler", label: "Anbieter: fehlgeschlagen, App: bezahlt" },
  anbieter_ruecklastschrift: { level: "fehler", label: "Rücklastschrift nicht übernommen" },
  anbieter_betrag: { level: "fehler", label: "Betrag beim Anbieter weicht ab" },
  anbieter_fehlt: { level: "warnung", label: "Zahlung beim Anbieter nicht gefunden" },
  anbieter_unbekannt: { level: "fehler", label: "Zahlung der App beim Anbieter ohne Zyklus" },
};

export interface ReconcileInput {
  now: Date;
  contracts: ReconcileContract[];
  /** Offene Zyklen und alle der letzten Tage (`RECONCILE_LOOKBACK_DAYS`) */
  cycles: ReconcileCycle[];
  /** null = Shopify nicht abgefragt */
  shopify: ShopifyContractState[] | null;
  /** Bestellungen der zuletzt bezahlten Zyklen; null = nicht abgefragt */
  orders: ShopifyOrderState[] | null;
  /**
   * Zahlungen je Anbieter seit `since`; fehlt ein Anbieter oder ist null, wird er nicht verglichen
   * (z. B. Adyen ohne Abfrage-API, Entscheidung 50).
   */
  payments: Partial<Record<Exclude<ReconcileProvider, "shopify">, ProviderPayment[] | null>>;
  /** Ab diesem Tag (JJJJ-MM-TT) wurden Zahlungen beim Anbieter abgefragt */
  paymentsSince: string;
  paymentOkTag: string;
  /** Tage nach dem Termin, ab denen eine unbezahlte Bestellung gemeldet wird */
  unpaidAfterDays: number;
}

/** So weit zurück lädt der Job abgeschlossene Zyklen */
export const RECONCILE_LOOKBACK_DAYS = 35;
/** Bestellungen der Zyklen, die in diesen Tagen bezahlt wurden, werden in Shopify geprüft */
export const ORDER_CHECK_DAYS = 3;

/** Ab wann eine laufende Abbuchung als hängend gilt: SEPA braucht Tage, Karte/PayPal Stunden */
export function chargingLimitMs(provider: ReconcileProvider): number {
  return provider === "gocardless" ? 8 * DAY_MS : 12 * HOUR_MS;
}

/** Erlaubte Shopify-Status je Status der App */
const SHOPIFY_STATUS: Record<ReconcileContract["status"], string[]> = {
  active: ["ACTIVE"],
  // Gekündigt läuft bis zur letzten Lieferung weiter; danach beendet die App den Vertrag
  cancelled: ["ACTIVE", "CANCELLED"],
  paused: ["PAUSED"],
  failed: ["FAILED", "PAUSED"],
  ended: ["CANCELLED", "EXPIRED", "FAILED", "STALE"],
};

/** Idempotenz-Schlüssel „<contractId>:<cycle>:<attempt>“ zerlegen */
function keyCycle(key: string | null): { contractId: string; cycle: number } | null {
  if (!key) return null;
  const [contractId, cycle] = key.split(":");
  const n = Number(cycle);
  return contractId && Number.isInteger(n) && n > 0 ? { contractId, cycle: n } : null;
}

const PROVIDER_NAME: Record<ReconcileProvider, string> = {
  shopify: "Shopify",
  adyen: "Adyen",
  gocardless: "GoCardless",
  paypal_direct: "PayPal",
};

const fmtDay = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;

/** Alle Abweichungen; Reihenfolge: Fehler zuerst, dann nach Abo-Nummer */
export function reconcile(input: ReconcileInput): Finding[] {
  const { now } = input;
  const findings: Finding[] = [];
  const byId = new Map(input.contracts.map((c) => [c.id, c]));
  const add = (
    code: FindingCode,
    contract: ReconcileContract | undefined | null,
    cycle: number | null,
    message: string,
  ) =>
    findings.push({
      code,
      level: FINDING_KINDS[code].level,
      contractId: contract?.id ?? null,
      number: contract?.number ?? null,
      cycle,
      message,
    });

  const cyclesOf = new Map<string, ReconcileCycle[]>();
  for (const c of input.cycles) {
    const list = cyclesOf.get(c.contractId) ?? [];
    list.push(c);
    cyclesOf.set(c.contractId, list);
  }

  // 1. App in sich
  for (const cy of input.cycles) {
    const contract = byId.get(cy.contractId);
    if (!contract) continue;
    const provider = contract.billingProvider;
    if ((cy.status === "paid" || cy.status === "charging") && cy.cycle > 1) {
      if (!appBills(contract.billingFrom, cy.dueAt))
        add(
          "abbuchung_vor_stichtag",
          contract,
          cy.cycle,
          contract.billingFrom
            ? `Termin ${fmtDay(berlinDay(cy.dueAt))} liegt vor dem Stichtag ${fmtDay(contract.billingFrom)}.`
            : "Abo hat keinen Stichtag (Altplattform rechnet noch ab).",
        );
    }
    if (cy.status === "charging" && now.getTime() - cy.dueAt.getTime() > chargingLimitMs(provider))
      add(
        "zahlung_haengt",
        contract,
        cy.cycle,
        `${PROVIDER_NAME[provider]}: seit ${fmtDay(berlinDay(cy.dueAt))} kein Ergebnis.`,
      );
    if (
      cy.status === "scheduled" &&
      now.getTime() - cy.dueAt.getTime() > DAY_MS &&
      (contract.status === "active" || contract.status === "cancelled") &&
      appBills(contract.billingFrom, cy.dueAt)
    )
      add(
        "zyklus_ueberfaellig",
        contract,
        cy.cycle,
        `Fällig seit ${fmtDay(berlinDay(cy.dueAt))}, Abbuchung nicht gestartet.`,
      );
    if (
      provider !== "shopify" &&
      cy.status === "paid" &&
      cy.cycle > 1 &&
      !cy.orderSyncedAt &&
      cy.paidAt &&
      now.getTime() - cy.paidAt.getTime() > 6 * HOUR_MS
    )
      add(
        "bezahlt_ohne_bestellung",
        contract,
        cy.cycle,
        `Bezahlt am ${fmtDay(berlinDay(cy.paidAt))}, Bestellung in Shopify fehlt bzw. ohne Zahlung.`,
      );
    if (
      cy.status === "failed" &&
      cy.shopifyOrderGid &&
      now.getTime() - cy.dueAt.getTime() > input.unpaidAfterDays * DAY_MS
    )
      add(
        "bestellung_unbezahlt",
        contract,
        cy.cycle,
        `Bestellung zum ${fmtDay(berlinDay(cy.dueAt))} ist seit über ${input.unpaidAfterDays} Tagen unbezahlt – stornieren oder nachfassen.`,
      );
  }
  for (const [contractId, list] of cyclesOf) {
    const contract = byId.get(contractId);
    const paidDays = new Map<string, number>();
    for (const cy of list.filter((c) => c.status === "paid")) {
      const day = berlinDay(cy.dueAt);
      const other = paidDays.get(day);
      if (other !== undefined)
        add(
          "doppelt_bezahlt",
          contract,
          cy.cycle,
          `Lieferung ${other} und ${cy.cycle} sind beide zum ${fmtDay(day)} bezahlt.`,
        );
      else paidDays.set(day, cy.cycle);
    }
  }
  for (const contract of input.contracts) {
    if (contract.status !== "active" && contract.status !== "cancelled") continue;
    if (!contract.billingFrom) continue;
    const open = (cyclesOf.get(contract.id) ?? []).some(
      (c) => c.status === "scheduled" || c.status === "charging",
    );
    if (open) continue;
    if (!contract.nextBillingAt) {
      if (contract.status === "active")
        add("kein_termin", contract, null, "Aktiv, aber ohne nächsten Abbuchungstermin.");
    } else if (now.getTime() - contract.nextBillingAt.getTime() > DAY_MS)
      add(
        "termin_ueberfaellig",
        contract,
        null,
        `Termin ${fmtDay(berlinDay(contract.nextBillingAt))} verstrichen, keine Abbuchung angelegt.`,
      );
  }

  // 2. App ↔ Shopify (Verträge)
  if (input.shopify) {
    const inShopify = new Map(input.shopify.map((s) => [s.gid, s]));
    const known = new Set<string>();
    for (const contract of input.contracts) {
      if (!contract.shopifyContractGid) continue;
      known.add(contract.shopifyContractGid);
      const s = inShopify.get(contract.shopifyContractGid);
      if (!s) {
        if (contract.status !== "ended")
          add("shopify_vertrag_fehlt", contract, null, "Vertrag ist in Shopify nicht (mehr) da.");
        continue;
      }
      if (!SHOPIFY_STATUS[contract.status].includes(s.status)) {
        add("shopify_status", contract, null, `App: ${contract.status}, Shopify: ${s.status}.`);
        continue;
      }
      if (contract.status === "active" && contract.nextBillingAt && s.nextBillingDate) {
        const ours = berlinDay(contract.nextBillingAt);
        const theirs = berlinDay(new Date(s.nextBillingDate));
        if (ours !== theirs)
          add(
            "shopify_termin",
            contract,
            null,
            `App: ${fmtDay(ours)}, Shopify: ${fmtDay(theirs)}.`,
          );
      }
    }
    for (const s of input.shopify)
      if (!known.has(s.gid) && s.status !== "CANCELLED" && s.status !== "EXPIRED")
        add(
          "shopify_vertrag_unbekannt",
          null,
          null,
          `${s.gid.split("/").pop()} (${s.status}) fehlt in der App – Webhook verpasst?`,
        );
  }

  // 3. App ↔ Shopify (Bestellungen zuletzt bezahlter Zyklen)
  if (input.orders) {
    const orders = new Map(input.orders.map((o) => [o.gid, o]));
    for (const cy of input.cycles) {
      if (cy.status !== "paid" || !cy.shopifyOrderGid || cy.chargedBackAt) continue;
      const order = orders.get(cy.shopifyOrderGid);
      if (!order || order.cancelled) continue;
      const contract = byId.get(cy.contractId);
      const name = cy.shopifyOrderGid.split("/").pop();
      if (
        order.financialStatus &&
        !["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(order.financialStatus)
      )
        add(
          "bestellung_nicht_bezahlt",
          contract,
          cy.cycle,
          `Bestellung ${name}: Shopify zeigt ${order.financialStatus}.`,
        );
      else if (!order.tags.includes(input.paymentOkTag))
        add(
          "bestellung_ohne_payment_ok",
          contract,
          cy.cycle,
          `Bestellung ${name} ohne Tag ${input.paymentOkTag} – easyDHL druckt kein Label.`,
        );
    }
  }

  // 4. App ↔ Anbieter (Weg B)
  for (const [provider, payments] of Object.entries(input.payments) as [
    Exclude<ReconcileProvider, "shopify">,
    ProviderPayment[] | null,
  ][]) {
    if (!payments) continue;
    const byPayment = new Map(payments.map((p) => [p.paymentId, p]));
    const matched = new Set<string>();
    for (const cy of input.cycles) {
      const contract = byId.get(cy.contractId);
      if (contract?.billingProvider !== provider) continue;
      let payment = cy.providerPaymentId ? byPayment.get(cy.providerPaymentId) : undefined;
      if (!payment && cy.status === "charging")
        payment = payments.find((p) => {
          const k = keyCycle(p.key);
          return k?.contractId === cy.contractId && k.cycle === cy.cycle;
        });
      if (payment) matched.add(payment.paymentId);
      const name = PROVIDER_NAME[provider];
      if (!payment) {
        if (
          cy.providerPaymentId &&
          (cy.status === "paid" || cy.status === "charging") &&
          berlinDay(cy.dueAt) >= input.paymentsSince &&
          now.getTime() - cy.dueAt.getTime() > DAY_MS
        )
          add(
            "anbieter_fehlt",
            contract,
            cy.cycle,
            `${name}: Zahlung ${cy.providerPaymentId} nicht gefunden.`,
          );
        continue;
      }
      if (payment.status === "paid" && (cy.status === "failed" || cy.status === "charging")) {
        // Laufende Abbuchung mit frischem Ergebnis: der Webhook kommt meist gleich – erst nach einem Tag melden
        if (cy.status === "failed" || now.getTime() - cy.dueAt.getTime() > DAY_MS)
          add(
            "anbieter_bezahlt",
            contract,
            cy.cycle,
            `${name}: ${payment.paymentId} bezahlt, in der App ${cy.status === "failed" ? "fehlgeschlagen" : "noch offen"}.`,
          );
      } else if (payment.status === "failed" && cy.status === "paid")
        add(
          "anbieter_fehlgeschlagen",
          contract,
          cy.cycle,
          `${name}: ${payment.paymentId} fehlgeschlagen, in der App bezahlt.`,
        );
      else if (payment.status === "chargeback" && !cy.chargedBackAt)
        add(
          "anbieter_ruecklastschrift",
          contract,
          cy.cycle,
          `${name}: ${payment.paymentId} zurückgebucht, in der App nicht vermerkt.`,
        );
      if (payment.amount !== null && payment.amount !== cy.amount)
        add(
          "anbieter_betrag",
          contract,
          cy.cycle,
          `${name}: ${formatPrice(payment.amount)} statt ${formatPrice(cy.amount)}.`,
        );
    }
    // Zahlungen mit unserem Schlüssel ohne passenden Zyklus (Antwort verloren, doppelt angelegt)
    for (const p of payments) {
      if (matched.has(p.paymentId) || p.status === "failed") continue;
      const k = keyCycle(p.key);
      if (!k) continue; // nicht von der App (z. B. Altplattform)
      const cy = cyclesOf.get(k.contractId)?.find((c) => c.cycle === k.cycle);
      add(
        "anbieter_unbekannt",
        byId.get(k.contractId),
        k.cycle,
        `${PROVIDER_NAME[provider]}: ${p.paymentId} (${p.status}) gehört zu keinem Zyklus der App${cy ? ` (Zyklus hat ${cy.providerPaymentId ?? "keine Zahlung"})` : ""}.`,
      );
    }
  }

  return findings.sort(
    (a, b) =>
      (a.level === b.level ? 0 : a.level === "fehler" ? -1 : 1) ||
      (a.number ?? 0) - (b.number ?? 0) ||
      (a.cycle ?? 0) - (b.cycle ?? 0),
  );
}

/** Anzahl je Art, für Übersicht und Mail */
export function summarizeFindings(findings: Finding[]): Partial<Record<FindingCode, number>> {
  const out: Partial<Record<FindingCode, number>> = {};
  for (const f of findings) out[f.code] = (out[f.code] ?? 0) + 1;
  return out;
}

/* ---- Trockenlauf am 21. vor dem Stichtag (Konzept §8 Schritt 6) ---- */

/** Eine Abbuchung, wie die App bzw. die Altplattform sie an dem Tag vornimmt */
export interface DryRunCharge {
  /** ID der Altplattform (Spalte `subscription_id` bzw. Import-Referenz „rails:<id>“) */
  legacyId: string;
  amount: number;
}

export interface DryRunReport {
  day: string;
  app: { count: number; amount: number };
  legacy: { count: number; amount: number };
  matched: number;
  onlyApp: DryRunCharge[];
  onlyLegacy: DryRunCharge[];
  amountDiffs: { legacyId: string; app: number; legacy: number }[];
}

/** Liste der Altplattform lesen: Spalten `subscription_id` und `amount` (Euro „12,34“ oder Cent) */
export function readLegacyCharges(
  text: string,
): { ok: true; charges: DryRunCharge[] } | { ok: false; error: string } {
  const rows = parseCsv(text);
  const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  const id = header.indexOf("subscription_id");
  const amount = header.indexOf("amount");
  if (id < 0 || amount < 0)
    return { ok: false, error: "Spalten subscription_id und amount werden gebraucht." };
  const charges: DryRunCharge[] = [];
  for (const [i, row] of rows.entries()) {
    if (row.every((c) => c.trim() === "")) continue;
    const legacyId = (row[id] ?? "").trim();
    const raw = (row[amount] ?? "").trim();
    const cents = /^\d+$/.test(raw)
      ? Number(raw)
      : /^\d+([.,]\d{1,2})?$/.test(raw)
        ? Math.round(Number(raw.replace(",", ".")) * 100)
        : NaN;
    if (!legacyId || !Number.isFinite(cents))
      return { ok: false, error: `Zeile ${i + 2}: subscription_id oder amount ungültig.` };
    charges.push({ legacyId, amount: cents });
  }
  return { ok: true, charges };
}

/** Abbuchungen der App (Trockenmodus) mit denen der Altplattform am selben Tag vergleichen */
export function compareDryRun(
  day: string,
  app: DryRunCharge[],
  legacy: DryRunCharge[],
): DryRunReport {
  const legacyById = new Map<string, number>();
  for (const l of legacy) legacyById.set(l.legacyId, (legacyById.get(l.legacyId) ?? 0) + l.amount);
  const appById = new Map<string, number>();
  for (const a of app) appById.set(a.legacyId, (appById.get(a.legacyId) ?? 0) + a.amount);
  const report: DryRunReport = {
    day,
    app: { count: app.length, amount: app.reduce((s, a) => s + a.amount, 0) },
    legacy: { count: legacy.length, amount: legacy.reduce((s, l) => s + l.amount, 0) },
    matched: 0,
    onlyApp: [],
    onlyLegacy: [],
    amountDiffs: [],
  };
  for (const [legacyId, amount] of appById) {
    const other = legacyById.get(legacyId);
    if (other === undefined) report.onlyApp.push({ legacyId, amount });
    else if (other !== amount) report.amountDiffs.push({ legacyId, app: amount, legacy: other });
    else report.matched++;
  }
  for (const [legacyId, amount] of legacyById)
    if (!appById.has(legacyId)) report.onlyLegacy.push({ legacyId, amount });
  return report;
}
