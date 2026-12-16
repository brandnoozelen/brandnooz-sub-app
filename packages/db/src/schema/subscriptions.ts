/*
 * Quelle: wawisys packages/db/src/schema/subscription-contracts.ts (Stand 03.12.2026).
 * Abo-App: shop_id statt tenant_id; Artikel, Kunden und Bestellungen liegen in Shopify (nur GIDs);
 * neu: Abrechnungsweg (BillingProvider), Zahlungsreferenz verschlüsselt, Stichtag der Abrechnung
 * (genau eine abbuchende Stelle, CLAUDE.md Regel 2), Pausen-Zähler je Jahr, Herkunft aus der
 * Altplattform. Ohne Mitgliedschaft, Einmal-Artikel, Portal-Tokens (folgen in A6).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  DEFAULT_CANCEL_REASONS,
  type CancelReason,
  type CustomerAction,
  type Discount,
  type DiscountStep,
  type FixedSchedule,
  type GiftInfo,
  type PlanGift,
  type PlanPrepaid,
  type PlanTerms,
  type PlanTrial,
  type RetentionDiscount,
} from "@bnz-abo/core/subscriptions";
import {
  DEFAULT_COOL,
  DEFAULT_ORDER_TAGS,
  type CoolSettings,
  type OrderTagSettings,
} from "@bnz-abo/core/orders";
import { createdAt, shopId, updatedAt } from "./columns.js";
import { shops } from "./shops.js";

export const intervalUnitEnum = pgEnum("interval_unit", ["day", "week", "month", "year"]);

/**
 * Wer bucht ab (Konzept §2): shopify = Weg A (Billing Attempt), adyen/gocardless = Weg B (die App
 * beim Anbieter, Shopify-Bestellung unbezahlt), paypal_direct = Rückfall für PayPal.
 */
export const billingProviderEnum = pgEnum("billing_provider", [
  "shopify",
  "adyen",
  "gocardless",
  "paypal_direct",
]);

/**
 * active, paused (bis `paused_until`), cancelled (gekündigt, läuft bis `ends_after_delivery`),
 * ended (vorbei), failed (Zahlung endgültig fehlgeschlagen)
 */
export const contractStatusEnum = pgEnum("contract_status", [
  "active",
  "paused",
  "cancelled",
  "ended",
  "failed",
]);

/** scheduled → charging (Abbuchung läuft) → paid | failed; skipped bei Pause/Überspringen */
export const cycleStatusEnum = pgEnum("cycle_status", [
  "scheduled",
  "charging",
  "paid",
  "failed",
  "skipped",
]);

/** Einstellungen je Shop. Fehlt die Zeile, gelten die Vorgaben. */
export const shopSettings = pgTable(
  "shop_settings",
  {
    shopId: uuid()
      .primaryKey()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** Erlaubte Kundenaktionen im Portal; Kündigen ist immer erlaubt (§ 312k BGB) */
    customerActions: jsonb()
      .$type<CustomerAction[]>()
      .notNull()
      .default(["pause", "changeAddress"]),
    /** Erinnerung bzw. SEPA-Vorabankündigung so viele Tage vor der Abbuchung */
    reminderDays: integer().notNull().default(7),
    /** Abgelehnte Abbuchung: erneut so viele Tage nach dem Termin (aufsteigend) */
    retryDays: jsonb().$type<number[]>().notNull().default([3, 7]),
    /** Nach dem letzten Fehlversuch: Abo pausieren oder beenden (Status „failed“) */
    afterFailure: text().notNull().default("pause"),
    /** Welpenschutz: mindestens so viele Werktage zwischen Erstbestellung und nächster Abbuchung */
    puppyProtectionDays: integer().notNull().default(7),
    /** shift = um die Werktage verschieben (a), next = auf den nächsten Termin (b) – offen, Konzept §10.6 */
    puppyProtectionMode: text().notNull().default("shift"),
    /** Feiertage für Werktage: DE = bundesweit, sonst Bundesland (z. B. DE-HH) */
    holidayRegion: text().notNull().default("DE"),
    /** Kündigungsgründe mit Rückhalteangebot im Portal; „Anderer Grund“ kommt dazu */
    cancelReasons: jsonb().$type<CancelReason[]>().notNull().default(DEFAULT_CANCEL_REASONS),
    /** SEPA (GoCardless): Zahlung so viele Tage vor dem Termin anlegen, damit sie am Termin eingezogen wird */
    sepaLeadDays: integer().notNull().default(6),
    /** Kundenportal: so oft je Kalenderjahr pausieren (Reset 1.1.); 0 = gar nicht */
    pauseLimitPerYear: integer().notNull().default(2),
    /** Kundenportal: Hinweis unter „Pausieren“ (z. B. was mit der Box passiert) */
    pauseNote: text().notNull().default(""),
    /** Warnungen aus dem täglichen Abgleich an diese Adresse */
    alertEmail: text(),
    /** Bestell-Tags für easyDHL (A8): Tag-Namen und Quellen für Prime/Alkohol */
    orderTags: jsonb().$type<OrderTagSettings>().notNull().default(DEFAULT_ORDER_TAGS),
    /** Cool-Gutscheine (A8): Kollektion, Wert, Gültigkeit, Kombinierbarkeit */
    cool: jsonb().$type<CoolSettings>().notNull().default(DEFAULT_COOL),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "shop_settings_values",
      sql`${t.reminderDays} between 0 and 14 and ${t.afterFailure} in ('pause', 'cancel')
        and jsonb_array_length(${t.retryDays}) <= 5
        and ${t.puppyProtectionDays} between 0 and 30
        and ${t.puppyProtectionMode} in ('shift', 'next')
        and ${t.sepaLeadDays} between 2 and 14
        and ${t.pauseLimitPerYear} between 0 and 12`,
    ),
  ],
);

/**
 * Ausgabe = Box eines Monats (Brandnooz: Classic Box). Im Produkt-Block wählbar, solange der Tag im
 * Verkaufsfenster liegt; die Wahl bestimmt den ersten Abbuchungstermin (abo-core `firstRenewal`).
 */
export const editions = pgTable(
  "editions",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    /** „JJJJ-MM“ */
    month: text().notNull(),
    title: text().notNull(),
    saleFrom: date().notNull(),
    saleUntil: date().notNull(),
    deliveryNote: text().notNull().default(""),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex().on(t.shopId, t.month),
    check(
      "editions_values",
      sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and ${t.saleFrom} <= ${t.saleUntil}`,
    ),
  ],
);

/** Abo-Plan der App → Selling Plan in Shopify (eine Gruppe je Plan). */
export const plans = pgTable(
  "plans",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    name: text().notNull(),
    intervalUnit: intervalUnitEnum().notNull(),
    intervalCount: integer().notNull(),
    discount: jsonb().$type<Discount>().notNull().default({ type: "none" }),
    discountSteps: jsonb().$type<DiscountStep[]>().notNull().default([]),
    minDeliveries: integer(),
    maxDeliveries: integer(),
    gift: jsonb().$type<PlanGift>(),
    trial: jsonb().$type<PlanTrial>(),
    /** Feste Termine im Monat mit Bestellschluss (Brandnooz: 21.) */
    fixed: jsonb().$type<FixedSchedule>(),
    prepaid: jsonb().$type<PlanPrepaid>(),
    /** Geschenk-Abo (Brandnooz: Prepaid als Geschenk endet nach der letzten Box) */
    isGift: boolean().notNull().default(false),
    /** Höchstens so viele Pausen je Kalenderjahr (Reset 1.1.); null = unbegrenzt */
    pauseLimitPerYear: integer(),
    active: boolean().notNull().default(true),
    position: integer().notNull().default(0),
    /** Shopify: Gruppe und Plan nach dem Sync; null = noch nicht übertragen */
    shopifyGroupGid: text(),
    shopifyPlanGid: text(),
    syncedAt: timestamp({ withTimezone: true }),
    syncError: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("plans_id_shop").on(t.id, t.shopId),
    index().on(t.shopId),
    uniqueIndex().on(t.shopId, t.shopifyPlanGid),
    check(
      "plans_values",
      sql`${t.intervalCount} between 1 and 365
        and (${t.minDeliveries} is null or ${t.minDeliveries} >= 1)
        and (${t.maxDeliveries} is null or ${t.maxDeliveries} >= 1)
        and (${t.pauseLimitPerYear} is null or ${t.pauseLimitPerYear} >= 0)`,
    ),
  ],
);

/** Produkte bzw. Varianten in Shopify, an denen der Plan angeboten wird – genau eins je Zeile. */
export const planProducts = pgTable(
  "plan_products",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    planId: uuid().notNull(),
    productGid: text(),
    variantGid: text(),
    /** Anzeige, Momentaufnahme */
    title: text().notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.planId, t.shopId],
      foreignColumns: [plans.id, plans.shopId],
      name: "plan_products_plan_same_shop",
    }).onDelete("cascade"),
    uniqueIndex().on(t.planId, t.productGid),
    uniqueIndex().on(t.planId, t.variantGid),
    index().on(t.shopId),
    check("plan_products_one_target", sql`num_nonnulls(${t.productGid}, ${t.variantGid}) = 1`),
  ],
);

/** Abo eines Kunden – Spiegel des Shopify-Vertrags plus das, was nur die App weiß. */
export const contracts = pgTable(
  "contracts",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    /** Fortlaufend je Shop ab 1 (Anzeige „Abo 12“) */
    number: integer().notNull(),
    /** gid://shopify/SubscriptionContract/…; null, solange er (beim Import) noch nicht angelegt ist */
    shopifyContractGid: text(),
    shopifyCustomerGid: text(),
    email: text().notNull(),
    status: contractStatusEnum().notNull().default("active"),
    planId: uuid(),
    /** Bedingungen zum Abschluss – spätere Planänderungen gelten nicht rückwirkend */
    terms: jsonb().$type<PlanTerms>().notNull(),
    billingProvider: billingProviderEnum().notNull(),
    /**
     * Weg B: Referenz beim Anbieter, verschlüsselt (secret-box, Kontext „contracts.payment_ref:<id>“),
     * als JSON: Adyen { shopperReference, storedPaymentMethodId }, GoCardless { customerId, mandateId }
     */
    paymentRefEncrypted: text(),
    /**
     * Ab diesem Tag bucht die App ab (Stichtag der Kohorte). null = noch nicht – z. B. importiert,
     * die Altplattform rechnet noch ab. CLAUDE.md Regel 2: Vorher wird nie abgebucht.
     */
    billingFrom: date(),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    /** Nächste Abbuchung; null bei beendeten Abos */
    nextBillingAt: timestamp({ withTimezone: true }),
    /** Bisher bezahlte Lieferungen (inkl. Erstbestellung) */
    deliveries: integer().notNull().default(0),
    pausedUntil: timestamp({ withTimezone: true }),
    /** Pausen-Zähler: Anzahl in `pauseYear` (Reset beim Jahreswechsel) */
    pauseYear: integer(),
    pausesInYear: integer().notNull().default(0),
    cancelledAt: timestamp({ withTimezone: true }),
    /** Gekündigt: endet nach dieser Lieferung (Mindestlaufzeit berücksichtigt) */
    endsAfterDelivery: integer(),
    cancelReason: text(),
    /** Takt nach Pause oder verschobenem Termin: Lieferung `anchorCycle` liegt auf `scheduleAnchor` */
    scheduleAnchor: timestamp({ withTimezone: true }),
    anchorCycle: integer(),
    retentionDiscount: jsonb().$type<RetentionDiscount>(),
    /** Prepaid: Lieferungen bis einschließlich dieser sind bezahlt; null ohne Prepaid */
    prepaidThrough: integer(),
    /** Prepaid „weiter monatlich“: Vertrag in Shopify auf Abrechnung je Lieferung umgestellt (A4) */
    prepaidSwitchedAt: timestamp({ withTimezone: true }),
    giftInfo: jsonb().$type<GiftInfo>(),
    /** Gewählte Startausgabe „JJJJ-MM“ (Produkt-Block); null = ohne Ausgaben-Wahl */
    startEdition: text(),
    /** Umzug: Herkunft „rails:100234“ – derselbe Import legt das Abo nicht zweimal an */
    importRef: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("contracts_id_shop").on(t.id, t.shopId),
    foreignKey({
      columns: [t.planId, t.shopId],
      foreignColumns: [plans.id, plans.shopId],
      name: "contracts_plan_same_shop",
    }),
    uniqueIndex().on(t.shopId, t.number),
    uniqueIndex().on(t.shopId, t.importRef),
    uniqueIndex().on(t.shopId, t.shopifyContractGid),
    index().on(t.shopId, t.status),
    index().on(t.nextBillingAt),
    index().on(t.shopId, t.email),
    check(
      "contracts_values",
      sql`${t.number} >= 1 and ${t.deliveries} >= 0 and ${t.pausesInYear} >= 0
        and (${t.endsAfterDelivery} is null or ${t.endsAfterDelivery} >= 0)
        and (${t.billingProvider} = 'shopify' or ${t.paymentRefEncrypted} is not null
             or ${t.billingFrom} is null)`,
    ),
  ],
);

/** Positionen eines Abos (Box-Variante). Titel und SKU als Momentaufnahme. */
export const contractLines = pgTable(
  "contract_lines",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    contractId: uuid().notNull(),
    shopifyLineGid: text(),
    variantGid: text().notNull(),
    sku: text().notNull().default(""),
    title: text().notNull(),
    quantity: integer().notNull(),
    /** Stückpreis vor Abo-Rabatt in Cent (Bestandspreis aus dem Umzug bleibt erhalten) */
    basePrice: integer().notNull(),
    /** Angekündigte Preiserhöhung: gilt ab der ersten Abbuchung an oder nach `pendingFrom` */
    pendingPrice: integer(),
    pendingFrom: timestamp({ withTimezone: true }),
    position: integer().notNull().default(0),
  },
  (t) => [
    foreignKey({
      columns: [t.contractId, t.shopId],
      foreignColumns: [contracts.id, contracts.shopId],
      name: "contract_lines_contract_same_shop",
    }).onDelete("cascade"),
    index().on(t.contractId),
    check("contract_lines_values", sql`${t.quantity} between 1 and 99 and ${t.basePrice} >= 0`),
  ],
);

/**
 * Eine Abbuchung bzw. Lieferung. (contract_id, cycle) eindeutig – nie doppelt buchen; der
 * Idempotenz-Schlüssel beim Anbieter ist „<contract_id>:<cycle>:<attempt>“.
 */
export const billingCycles = pgTable(
  "billing_cycles",
  {
    shopId: shopId(),
    contractId: uuid().notNull(),
    /** 1 = erste Lieferung (Abschluss im Checkout bzw. erste Abbuchung nach dem Umzug) */
    cycle: integer().notNull(),
    status: cycleStatusEnum().notNull().default("scheduled"),
    dueAt: timestamp({ withTimezone: true }).notNull(),
    /** Betrag in Cent, beim Anlegen berechnet (Rabattstaffel, Preis) */
    amount: integer().notNull(),
    shopifyOrderGid: text(),
    shopifyBillingAttemptGid: text(),
    /** Weg B: Zahlung beim Anbieter (Adyen pspReference, GoCardless PM…) */
    providerPaymentId: text(),
    attempts: integer().notNull().default(0),
    lastError: text(),
    remindedAt: timestamp({ withTimezone: true }),
    retryAt: timestamp({ withTimezone: true }),
    paidAt: timestamp({ withTimezone: true }),
    /** Weg B: Bestellung in Shopify angelegt, Zahlung eingetragen und `payment-ok` gesetzt (A5) */
    orderSyncedAt: timestamp({ withTimezone: true }),
    /** Weg B: Rücklastschrift bzw. Chargeback nach der Zahlung (A5) */
    chargedBackAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.contractId, t.cycle] }),
    foreignKey({
      columns: [t.contractId, t.shopId],
      foreignColumns: [contracts.id, contracts.shopId],
      name: "billing_cycles_contract_same_shop",
    }).onDelete("cascade"),
    index().on(t.status, t.dueAt),
    index().on(t.providerPaymentId),
    // Je Abo höchstens ein offener Zyklus – auch wenn zwei Planer gleichzeitig laufen
    uniqueIndex("billing_cycles_one_open")
      .on(t.contractId)
      .where(sql`${t.status} in ('scheduled', 'charging')`),
    check(
      "billing_cycles_values",
      sql`${t.cycle} >= 1 and ${t.attempts} >= 0 and ${t.amount} >= 0`,
    ),
  ],
);

/** Verlauf eines Abos: wer hat wann was geändert (Händler, Kunde, System, Import). */
export const contractEvents = pgTable(
  "contract_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    contractId: uuid().notNull(),
    /** z. B. created, imported, activated, paused, resumed, skipped, cancelled, charged, payment_failed */
    type: text().notNull(),
    actor: text().notNull(),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.contractId, t.shopId],
      foreignColumns: [contracts.id, contracts.shopId],
      name: "contract_events_contract_same_shop",
    }).onDelete("cascade"),
    index().on(t.contractId, t.createdAt),
    check("contract_events_actor", sql`${t.actor} in ('merchant', 'customer', 'system', 'import')`),
  ],
);

/**
 * Kündigung über den Kündigungsbutton (§ 312k BGB): ohne Login, wie eingegeben gespeichert. Passt
 * sie zu einem Abo (Nummer und E-Mail) und ist sie ordentlich, wird sie sofort wirksam; sonst
 * prüft Brandnooz.
 */
export const cancellations = pgTable(
  "cancellations",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    contractId: uuid(),
    name: text().notNull(),
    email: text().notNull(),
    /** Wie eingegeben: Abo-Nummer oder andere Angabe zum Vertrag */
    contract: text().notNull(),
    kind: text().notNull(),
    reason: text().notNull().default(""),
    effectiveDate: text(),
    applied: boolean().notNull().default(false),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    decision: text(),
    decidedAt: timestamp({ withTimezone: true }),
    decisionNote: text(),
  },
  (t) => [
    foreignKey({
      columns: [t.contractId, t.shopId],
      foreignColumns: [contracts.id, contracts.shopId],
      name: "cancellations_contract_same_shop",
    }),
    index().on(t.shopId, t.receivedAt),
    check("cancellations_kind", sql`${t.kind} in ('ordinary', 'extraordinary')`),
    check(
      "cancellations_decision",
      sql`${t.decision} is null or ${t.decision} in ('accepted', 'rejected')`,
    ),
  ],
);

/**
 * Abo-Mails (Ausgang). Der Planer und die Webhooks legen sie hier ab; verschickt werden sie, sobald
 * der Versandweg feststeht (SMTP oder Klaviyo, Konzept §10.7). `key` macht jede Mail einmalig, z. B.
 * „reminder:<cycle>“ – ein zweiter Planer-Lauf legt dieselbe Mail nicht noch einmal an.
 *
 * pending = wartet auf Versand; sent = verschickt; skipped = nicht mehr sinnvoll (zu alt, Abo weg)
 */
export const mails = pgTable(
  "mails",
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: shopId(),
    /** null: Mail ohne zugeordnetes Abo (Anmeldelink, Kündigung ohne passendes Abo – A6) */
    contractId: uuid(),
    /** Vorlage aus abo-core MAIL_TEMPLATES, z. B. subscription_reminder */
    template: text().notNull(),
    key: text().notNull(),
    /** Empfänger beim Anlegen (Geschenk: die beschenkte Person) */
    recipient: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    status: text().notNull().default("pending"),
    error: text(),
    /** Fehlgeschlagene Versandversuche (SMTP); nach MAX_MAIL_ATTEMPTS Status „failed“ */
    attempts: integer().notNull().default(0),
    /** Nächster Versuch nach einem Fehler; null = sofort */
    nextAttemptAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    sentAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({
      columns: [t.contractId, t.shopId],
      foreignColumns: [contracts.id, contracts.shopId],
      name: "mails_contract_same_shop",
    }).onDelete("cascade"),
    uniqueIndex().on(t.contractId, t.key),
    uniqueIndex("mails_shop_key_without_contract")
      .on(t.shopId, t.key)
      .where(sql`${t.contractId} is null`),
    index().on(t.status, t.createdAt),
    check("mails_status", sql`${t.status} in ('pending', 'sent', 'skipped', 'failed')`),
  ],
);
