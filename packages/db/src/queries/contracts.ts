import type { GiftInfo, PlanTerms } from "@bnz-abo/core/subscriptions";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import { cancellations, contractEvents, contractLines, contracts } from "../schema/index.js";
import { open, seal, type Keyring } from "../secret-box.js";

export type Contract = typeof contracts.$inferSelect;
export type BillingProvider = Contract["billingProvider"];

/** Referenz beim Zahlungsanbieter (Weg B) */
export type PaymentRef =
  | {
      provider: "adyen";
      shopperReference: string;
      storedPaymentMethodId: string;
      /** Art des Tokens bei Adyen: „scheme“ (Karte, Vorgabe) oder z. B. „sepadirectdebit“ */
      paymentMethodType?: string;
    }
  | { provider: "gocardless"; customerId: string | null; mandateId: string }
  | { provider: "paypal_direct"; billingAgreementId: string };

export const paymentRefContext = (contractId: string) => `contracts.payment_ref:${contractId}`;

export interface NewContract {
  email: string;
  shopifyContractGid?: string | null;
  shopifyCustomerGid?: string | null;
  planId: string | null;
  terms: PlanTerms;
  billingProvider: BillingProvider;
  paymentRef?: PaymentRef | null;
  /** Stichtag der Abrechnung durch die App; null = noch nicht (Import) */
  billingFrom?: string | null;
  status?: Contract["status"];
  startedAt: Date;
  nextBillingAt: Date | null;
  deliveries?: number;
  prepaidThrough?: number | null;
  pauseYear?: number | null;
  pausesInYear?: number;
  endsAfterDelivery?: number | null;
  cancelledAt?: Date | null;
  giftInfo?: GiftInfo | null;
  importRef?: string | null;
  /** Gewählte Startausgabe „JJJJ-MM“ */
  startEdition?: string | null;
  /** Verlauf: Zusatzangaben zum Ereignis created/imported */
  details?: Record<string, unknown>;
  lines: { variantGid: string; title: string; sku?: string; quantity: number; basePrice: number }[];
  actor: "merchant" | "customer" | "system" | "import";
}

/**
 * Vertrag anlegen (im Shop-Kontext). Die Nummer wird unter einer Sperre je Shop vergeben, damit
 * zwei gleichzeitige Anlagen nicht dieselbe bekommen. Die Zahlungsreferenz liegt verschlüsselt.
 */
export async function createContract(
  tx: Tx,
  shopId: string,
  input: NewContract,
  keyring: Keyring,
): Promise<{ id: string; number: number }> {
  if (input.paymentRef && input.paymentRef.provider !== input.billingProvider)
    throw new Error("Zahlungsreferenz passt nicht zum Abrechnungsweg");
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contract_number:${shopId}`}))`);
  const [max] = await tx
    .select({ n: sql<number | null>`max(${contracts.number})` })
    .from(contracts);
  const number = (max?.n ?? 0) + 1;
  const id = crypto.randomUUID();
  await tx.insert(contracts).values({
    id,
    shopId,
    number,
    email: input.email.trim().toLowerCase(),
    shopifyContractGid: input.shopifyContractGid ?? null,
    shopifyCustomerGid: input.shopifyCustomerGid ?? null,
    planId: input.planId,
    terms: input.terms,
    billingProvider: input.billingProvider,
    paymentRefEncrypted: input.paymentRef
      ? seal(JSON.stringify(input.paymentRef), keyring, paymentRefContext(id))
      : null,
    billingFrom: input.billingFrom ?? null,
    status: input.status ?? "active",
    startedAt: input.startedAt,
    nextBillingAt: input.nextBillingAt,
    deliveries: input.deliveries ?? 0,
    prepaidThrough: input.prepaidThrough ?? null,
    pauseYear: input.pauseYear ?? null,
    pausesInYear: input.pausesInYear ?? 0,
    endsAfterDelivery: input.endsAfterDelivery ?? null,
    cancelledAt: input.cancelledAt ?? null,
    giftInfo: input.giftInfo ?? null,
    importRef: input.importRef ?? null,
    startEdition: input.startEdition ?? null,
  });
  if (input.lines.length > 0) {
    await tx.insert(contractLines).values(
      input.lines.map((l, position) => ({
        shopId,
        contractId: id,
        variantGid: l.variantGid,
        title: l.title,
        sku: l.sku ?? "",
        quantity: l.quantity,
        basePrice: l.basePrice,
        position,
      })),
    );
  }
  await tx.insert(contractEvents).values({
    shopId,
    contractId: id,
    type: input.actor === "import" ? "imported" : "created",
    actor: input.actor,
    details: { ...(input.importRef ? { importRef: input.importRef } : {}), ...input.details },
  });
  return { id, number };
}

export async function getContract(tx: Tx, id: string): Promise<Contract | null> {
  const [row] = await tx.select().from(contracts).where(eq(contracts.id, id));
  return row ?? null;
}

export async function getContractByShopifyGid(tx: Tx, gid: string): Promise<Contract | null> {
  const [row] = await tx.select().from(contracts).where(eq(contracts.shopifyContractGid, gid));
  return row ?? null;
}

export function readPaymentRef(contract: Contract, keyring: Keyring): PaymentRef | null {
  if (!contract.paymentRefEncrypted) return null;
  return JSON.parse(
    open(contract.paymentRefEncrypted, keyring, paymentRefContext(contract.id)),
  ) as PaymentRef;
}

/**
 * Abrechnung durch die App freischalten (Stichtag der Kohorte). Erst danach darf der Planer
 * abbuchen. Weg B braucht eine Zahlungsreferenz (Datenbank prüft das zusätzlich).
 */
export async function activateBilling(
  tx: Tx,
  shopId: string,
  contractId: string,
  from: string,
): Promise<void> {
  await tx.update(contracts).set({ billingFrom: from }).where(eq(contracts.id, contractId));
  await tx.insert(contractEvents).values({
    shopId,
    contractId,
    type: "activated",
    actor: "merchant",
    details: { billingFrom: from },
  });
}

/** Platzhalter für gelöschte E-Mail-Adressen (Spalte ist Pflicht). `.invalid` wird nie zugestellt. */
export const REDACTED_EMAIL = "geloescht@anonym.invalid";

export interface RedactResult {
  /** Abo-Nummern, deren Kundendaten gelöscht wurden */
  redacted: number[];
  /** Laufende Abos (aktiv, pausiert, gekündigt mit Restlieferungen): bleiben, Vertrag besteht */
  kept: number[];
  cancellations: number;
}

/**
 * DSGVO-Löschung eines Kunden (Webhook customers/redact). Beendete Abos werden anonymisiert:
 * E-Mail, Shopify-Kunde, Geschenkangaben, Kündigungsgrund, Verlaufsdetails und die lokale Kopie der
 * Zahlungsreferenz. Abo, Zyklen und Beträge bleiben für Buchhaltung und Auswertung. Beim Anbieter
 * wird nichts widerrufen (CLAUDE.md Regel 3). Laufende Abos bleiben unverändert – Shopify schickt
 * den Webhook erst, wenn der Kunde 6 Monate nicht bestellt hat; trifft er doch eins, prüft der Händler.
 */
export async function redactCustomer(
  tx: Tx,
  shopId: string,
  who: { customerGid: string | null; email: string | null },
): Promise<RedactResult> {
  const email = who.email?.trim().toLowerCase() || null;
  const match = [
    ...(who.customerGid ? [eq(contracts.shopifyCustomerGid, who.customerGid)] : []),
    ...(email ? [eq(contracts.email, email)] : []),
  ];
  if (match.length === 0) return { redacted: [], kept: [], cancellations: 0 };

  const found = await tx
    .select({ id: contracts.id, number: contracts.number, status: contracts.status })
    .from(contracts)
    .where(or(...match));
  const done = found.filter((c) => c.status === "ended" || c.status === "failed");
  const kept = found.filter((c) => !done.includes(c)).map((c) => c.number);
  const ids = done.map((c) => c.id);

  if (ids.length > 0) {
    await tx
      .update(contracts)
      .set({
        email: REDACTED_EMAIL,
        shopifyCustomerGid: null,
        paymentRefEncrypted: null,
        // Ohne Referenz darf Weg B nicht freigeschaltet sein (contracts_values)
        billingFrom: null,
        nextBillingAt: null,
        giftInfo: null,
        cancelReason: null,
      })
      .where(inArray(contracts.id, ids));
    await tx
      .update(contractEvents)
      .set({ details: {} })
      .where(inArray(contractEvents.contractId, ids));
    await tx
      .insert(contractEvents)
      .values(ids.map((contractId) => ({ shopId, contractId, type: "redacted", actor: "system" })));
  }

  // Kündigungen zu gelöschten Abos und solche ohne zugeordnetes Abo mit derselben E-Mail
  const cancellationMatch = [
    ...(ids.length > 0 ? [inArray(cancellations.contractId, ids)] : []),
    ...(email
      ? [and(isNull(cancellations.contractId), sql`lower(trim(${cancellations.email})) = ${email}`)]
      : []),
  ];
  const anonymized =
    cancellationMatch.length === 0
      ? []
      : await tx
          .update(cancellations)
          .set({
            name: "gelöscht",
            email: REDACTED_EMAIL,
            contract: "",
            reason: "",
            decisionNote: null,
          })
          .where(or(...cancellationMatch))
          .returning({ id: cancellations.id });

  return {
    redacted: done.map((c) => c.number),
    kept,
    cancellations: anonymized.length,
  };
}
