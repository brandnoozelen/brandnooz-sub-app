/*
 * Quelle: wawisys packages/db/src/queries/subscription-renewals.ts (Stand 03.12.2026), Planer
 * (planRenewals), completeRenewal, failRenewal.
 * Abo-App: Die Bestellung entsteht in Shopify (Billing Attempt), nicht hier – der Planer legt nur
 * Zyklen an und reiht je fälligem Zyklus einen Abbuchungs-Job ein. Weg B (A5): Der Job bucht beim
 * Anbieter ab (Adyen, GoCardless, PayPal direkt), danach entsteht die Bestellung in Shopify. Ohne Bestand, Versand, Boxen,
 * Rechnungsmodus, Einmal-Artikel. Neu: Stichtag der Kohorte (Regel 2), Abgleich mit dem Status in
 * Shopify, Mail-Ausgang statt Mail-Jobs. Zyklus-Nummer = Lieferung, die er bezahlt (1 = Checkout).
 */
import {
  appBills,
  cycleAmount,
  isFinished,
  MIN_REMINDER_MS,
  nextBillingAfter,
  nextDelivery,
  retryAt,
} from "@bnz-abo/core";
import { and, asc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import {
  billingCycles,
  contractEvents,
  contractLines,
  contracts,
  jobs,
  mails,
} from "../schema/index.js";
import { getShopSettings } from "./editions.js";
import { ensureMailSendJob } from "./mail-outbox.js";
import type { Contract } from "./contracts.js";

/** Abbuchung eines Zyklus über Shopify (Payload ChargeRequest) */
export const CHARGE_JOB = "billing_charge";
/** Status des Vertrags in Shopify nachziehen (Payload { contractId, action }) */
export const CONTRACT_STATUS_JOB = "contract_status";
/** Shopify schickt dem Kunden den Link „Zahlungsart aktualisieren“ (Payload { contractId }) */
export const PAYMENT_UPDATE_JOB = "payment_update_email";
/** Weg B: nach der Zahlung beim Anbieter die Bestellung in Shopify anlegen (Payload { contractId, cycle }) */
export const PROVIDER_ORDER_JOB = "provider_order";
/** Weg B: Webhook eines Zahlungsanbieters verarbeiten (Payload { provider, event }) */
export const PROVIDER_EVENT_JOB = "provider_event";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Abbuchung ohne Ergebnis so lange: Ergebnis in Shopify nachfragen (Webhook verloren) */
export const STALE_CHARGE_MS = 2 * 60 * 60 * 1000;
/** SEPA-Lastschrift: Ergebnis kommt erst Tage nach dem Einzug – seltener nachfragen */
export const STALE_SEPA_MS = 24 * 60 * 60 * 1000;

export type BillingCycle = typeof billingCycles.$inferSelect;
export type ContractStatusAction = "pause" | "fail" | "cancel" | "activate";

/** Ein Versuch einer Abbuchung; der Idempotenz-Schlüssel in Shopify ist „<contractId>:<cycle>:<attempt>“ */
export interface ChargeRequest {
  contractId: string;
  cycle: number;
  /** 1 = erster Versuch; je Fehlversuch einer mehr */
  attempt: number;
}

export const idempotencyKey = (r: ChargeRequest) => `${r.contractId}:${r.cycle}:${r.attempt}`;

/**
 * Weg B: Schlüssel des Billing Attempts, der die (unbezahlte) Bestellung in Shopify anlegt – einer
 * je Zyklus, egal wie viele Versuche beim Anbieter nötig waren.
 */
export const orderKey = (r: Pick<ChargeRequest, "contractId" | "cycle">) =>
  `${r.contractId}:${r.cycle}:order`;

export function parseOrderKey(key: string): Pick<ChargeRequest, "contractId" | "cycle"> | null {
  const m = /^([0-9a-f-]{36}):(\d+):order$/.exec(key);
  return m ? { contractId: m[1]!, cycle: Number(m[2]) } : null;
}

/** Umkehrung von `idempotencyKey`; null, wenn der Schlüssel nicht von dieser App stammt */
export function parseIdempotencyKey(key: string): ChargeRequest | null {
  const m = /^([0-9a-f-]{36}):(\d+):(\d+)$/.exec(key);
  return m ? { contractId: m[1]!, cycle: Number(m[2]), attempt: Number(m[3]) } : null;
}

async function addEvent(
  tx: Tx,
  shopId: string,
  contractId: string,
  type: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await tx.insert(contractEvents).values({ shopId, contractId, type, actor: "system", details });
}

export interface NewMail {
  /** null: Mail ohne Abo (Anmeldelink, Kündigung ohne passendes Abo) – `key` ist dann je Shop einmalig */
  contractId: string | null;
  template: string;
  /** Einmaligkeit je Abo, z. B. „reminder:4“ */
  key: string;
  recipient: string;
  data?: Record<string, unknown>;
}

/**
 * Mail in den Ausgang legen – dieselbe (Abo, key) nur einmal. true = neu angelegt. Eine neue Mail
 * stößt den Versand-Job des Shops an (läuft nach dem Commit; ohne SMTP bleibt sie „pending“).
 */
export async function enqueueMail(tx: Tx, shopId: string, mail: NewMail): Promise<boolean> {
  const rows = await tx
    .insert(mails)
    .values({ shopId, ...mail, data: mail.data ?? {} })
    .onConflictDoNothing()
    .returning({ id: mails.id });
  if (rows.length > 0) await ensureMailSendJob(tx, shopId);
  return rows.length > 0;
}

export async function listMails(tx: Tx, contractId: string) {
  return tx
    .select()
    .from(mails)
    .where(eq(mails.contractId, contractId))
    .orderBy(asc(mails.createdAt));
}

async function enqueue(tx: Tx, shopId: string, type: string, payload: Record<string, unknown>) {
  await tx.insert(jobs).values({ shopId, type, payload });
}

export async function endContract(
  tx: Tx,
  shopId: string,
  contract: Contract,
  reason: string,
  now: Date,
): Promise<void> {
  await tx
    .update(contracts)
    .set({ status: "ended", nextBillingAt: null, updatedAt: now })
    .where(eq(contracts.id, contract.id));
  await addEvent(tx, shopId, contract.id, "ended", { reason });
  await enqueueMail(tx, shopId, {
    contractId: contract.id,
    template: "subscription_ended",
    key: "ended",
    recipient: contract.email,
    data: { reason },
  });
  // Gekündigt: Vertrag läuft in Shopify noch – jetzt beenden. Befristete und Geschenk-Abos laufen
  // dort über maxCycles von selbst aus.
  if (contract.status === "cancelled" && contract.shopifyContractGid) {
    await enqueue(tx, shopId, CONTRACT_STATUS_JOB, { contractId: contract.id, action: "cancel" });
  }
}

export interface PlannerResult {
  /** Zyklen neu angelegt */
  created: number;
  reminders: number;
  ended: number;
  /** Abbuchungen jetzt eingereiht (erste Versuche und Wiederholungen) */
  charges: ChargeRequest[];
  /** Abbuchungen ohne Ergebnis, deren Stand in Shopify bzw. beim Anbieter erneut abgefragt wird */
  stale: ChargeRequest[];
  /** Weg B: bezahlt, aber Bestellung in Shopify noch nicht fertig – Job erneut eingereiht */
  orders: number;
  /** Zyklen übersprungen, weil die App für den Termin nicht (mehr) abbucht (Regel 2) */
  blocked: number;
  /** Abo-App (A10): Schritt 1 hat PLANNER_BATCH Abos bearbeitet, es warten weitere – gleich wieder laufen */
  more: boolean;
}

/**
 * So viele Abos legt ein Planer-Lauf in Schritt 1 höchstens an (Lasttest A10: 8.000 Abos am 14.
 * hielten sonst 27 s lang ihre Sperren).
 */
export const PLANNER_BATCH = 1000;

/**
 * Ein Lauf des Planers für den Shop im Kontext (Konzept §6). Sperrt Abos und Zyklen mit
 * SKIP LOCKED; der Primärschlüssel (Abo, Zyklus) und der Index „ein offener Zyklus je Abo“
 * verhindern doppelte Zyklen, auch wenn zwei Planer gleichzeitig laufen.
 *
 * 1. Termin im Vorlauf der Erinnerung → Zyklus mit Betrag anlegen, Erinnerung in den Ausgang
 * 2. Zyklus fällig (bzw. Wiederholung fällig) → „charging“, Abbuchungs-Job
 * 3. Abbuchung seit STALE_CHARGE_MS (SEPA: STALE_SEPA_MS) ohne Ergebnis → Job erneut (gleicher
 *    Idempotenz-Schlüssel, Shopify bzw. Anbieter liefern denselben Versuch)
 * 4. Weg B: bezahlt, aber die Bestellung in Shopify fehlt noch → Job erneut
 *
 * Weg A und B. GoCardless (SEPA) wird `sepaLeadDays` vor dem Termin eingereiht und mit
 * charge_date = Termin angelegt, damit am Termin eingezogen wird.
 */
export async function planRenewals(
  tx: Tx,
  shopId: string,
  now = new Date(),
): Promise<PlannerResult> {
  const settings = await getShopSettings(tx, shopId);
  const result: PlannerResult = {
    created: 0,
    reminders: 0,
    ended: 0,
    charges: [],
    stale: [],
    orders: 0,
    blocked: 0,
    more: false,
  };
  const leadMs = settings.sepaLeadDays * DAY_MS;

  // 1. Zyklen anlegen
  // Zyklus spätestens anlegen, wenn die SEPA-Zahlung eingereiht werden muss
  const horizon = new Date(
    now.getTime() + Math.max(settings.reminderDays, settings.sepaLeadDays) * DAY_MS,
  );
  const open = tx
    .select({ one: sql`1` })
    .from(billingCycles)
    .where(
      and(
        eq(billingCycles.contractId, contracts.id),
        inArray(billingCycles.status, ["scheduled", "charging"]),
      ),
    );
  const upcoming = await tx
    .select()
    .from(contracts)
    .where(
      and(
        inArray(contracts.status, ["active", "cancelled"]),
        isNotNull(contracts.billingFrom),
        lte(contracts.nextBillingAt, horizon),
        sql`not exists (${open})`,
      ),
    )
    .orderBy(asc(contracts.nextBillingAt))
    .limit(PLANNER_BATCH)
    .for("update", { skipLocked: true });
  result.more = upcoming.length === PLANNER_BATCH;

  const lines = upcoming.length
    ? await tx
        .select()
        .from(contractLines)
        .where(
          inArray(
            contractLines.contractId,
            upcoming.map((c) => c.id),
          ),
        )
    : [];

  for (const contract of upcoming) {
    // Mit Sperre erneut prüfen: Ein zweiter Planer kann das Abo eben erst freigegeben haben
    const [already] = await tx
      .select({ cycle: billingCycles.cycle })
      .from(billingCycles)
      .where(
        and(
          eq(billingCycles.contractId, contract.id),
          inArray(billingCycles.status, ["scheduled", "charging"]),
        ),
      );
    if (already) continue;
    const dueAt = contract.nextBillingAt!;
    if (isFinished(contract)) {
      await endContract(
        tx,
        shopId,
        contract,
        contract.status === "cancelled" ? "Gekündigt" : "Alle Lieferungen erfolgt",
        now,
      );
      result.ended++;
      continue;
    }
    if (!appBills(contract.billingFrom, dueAt)) {
      result.blocked++;
      continue;
    }
    const delivery = nextDelivery(contract);
    const amount = cycleAmount(
      lines.filter((l) => l.contractId === contract.id),
      contract.terms,
      delivery,
      dueAt,
      contract.retentionDiscount,
    );
    const inserted = await tx
      .insert(billingCycles)
      .values({ shopId, contractId: contract.id, cycle: delivery, dueAt, amount })
      .onConflictDoNothing()
      .returning({ cycle: billingCycles.cycle });
    if (inserted.length === 0) {
      // Lieferung schon einmal geplant, aber nie bezahlt (Pause, letzter Fehlversuch, Stichtag
      // zurückgenommen): denselben Zyklus wieder öffnen. Der nächste Versuch hat eine höhere
      // Nummer, also einen neuen Idempotenz-Schlüssel – bezahlt wird er trotzdem höchstens einmal.
      const reopened = await tx
        .update(billingCycles)
        .set({ status: "scheduled", dueAt, amount, retryAt: null, lastError: null, updatedAt: now })
        .where(
          and(
            eq(billingCycles.contractId, contract.id),
            eq(billingCycles.cycle, delivery),
            inArray(billingCycles.status, ["failed", "skipped"]),
          ),
        )
        .returning({ cycle: billingCycles.cycle });
      if (reopened.length === 0) continue;
    }
    result.created++;

    // Erste Abbuchung nach dem Prepaid-Block: Hinweis, dass es ab jetzt je Lieferung weitergeht
    if (contract.prepaidThrough !== null && delivery === contract.prepaidThrough + 1) {
      await enqueueMail(tx, shopId, {
        contractId: contract.id,
        template: "subscription_prepaid_ending",
        key: `prepaid_ending:${delivery}`,
        recipient: contract.email,
        data: { cycle: delivery, amount, dueAt: dueAt.toISOString() },
      });
    }
    if (settings.reminderDays > 0 && dueAt.getTime() - now.getTime() >= MIN_REMINDER_MS) {
      const fresh = await enqueueMail(tx, shopId, {
        contractId: contract.id,
        template: "subscription_reminder",
        key: `reminder:${delivery}`,
        recipient: contract.email,
        data: { cycle: delivery, amount, dueAt: dueAt.toISOString() },
      });
      if (fresh) {
        await tx
          .update(billingCycles)
          .set({ remindedAt: now })
          .where(and(eq(billingCycles.contractId, contract.id), eq(billingCycles.cycle, delivery)));
        result.reminders++;
      }
    }
  }

  // 2. Fällige Zyklen und fällige Wiederholungen abbuchen (SEPA: erster Versuch mit Vorlauf)
  const due = await tx
    .select({ cycle: billingCycles, contract: contracts })
    .from(billingCycles)
    .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
    .where(
      and(
        eq(billingCycles.status, "scheduled"),
        sql`coalesce(${billingCycles.retryAt}, ${billingCycles.dueAt} - case when ${contracts.billingProvider} = 'gocardless' then ${leadMs}::bigint * interval '1 millisecond' else interval '0' end) <= ${now.toISOString()}::timestamptz`,
        inArray(contracts.status, ["active", "cancelled"]),
      ),
    )
    .orderBy(asc(billingCycles.dueAt))
    .for("update", { of: [billingCycles], skipLocked: true });
  for (const { cycle, contract } of due) {
    const where = and(
      eq(billingCycles.contractId, cycle.contractId),
      eq(billingCycles.cycle, cycle.cycle),
    );
    // Stichtag zurückgenommen (Kohorte rückgängig), Abo ohne Shopify-Vertrag oder Weg B ohne
    // Zahlungsreferenz: nie abbuchen
    const reason = !contract.shopifyContractGid
      ? "Kein Vertrag in Shopify"
      : !appBills(contract.billingFrom, cycle.dueAt)
        ? "Kein Stichtag – die Altplattform rechnet ab"
        : contract.billingProvider !== "shopify" && !contract.paymentRefEncrypted
          ? "Keine Zahlungsreferenz beim Anbieter"
          : null;
    if (reason) {
      await tx
        .update(billingCycles)
        .set({ status: "skipped", lastError: reason, updatedAt: now })
        .where(where);
      await addEvent(tx, shopId, contract.id, "skipped", { cycle: cycle.cycle, reason });
      result.blocked++;
      continue;
    }
    await tx
      .update(billingCycles)
      .set({ status: "charging", retryAt: null, updatedAt: now })
      .where(where);
    const request = { contractId: contract.id, cycle: cycle.cycle, attempt: cycle.attempts + 1 };
    await enqueue(tx, shopId, CHARGE_JOB, { ...request });
    result.charges.push(request);
  }

  // 3. Abbuchung ohne Ergebnis (Webhook verloren, Job gescheitert): Stand in Shopify abfragen
  const pending = tx
    .select({ one: sql`1` })
    .from(jobs)
    .where(
      and(
        eq(jobs.type, CHARGE_JOB),
        inArray(jobs.status, ["queued", "running"]),
        sql`${jobs.payload}->>'contractId' = ${billingCycles.contractId}::text`,
        sql`(${jobs.payload}->>'cycle')::int = ${billingCycles.cycle}`,
      ),
    );
  const stale = await tx
    .select({ cycle: billingCycles })
    .from(billingCycles)
    .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
    .where(
      and(
        eq(billingCycles.status, "charging"),
        sql`${billingCycles.updatedAt} <= ${now.toISOString()}::timestamptz - case when ${contracts.billingProvider} = 'gocardless' then ${STALE_SEPA_MS}::bigint else ${STALE_CHARGE_MS}::bigint end * interval '1 millisecond'`,
        sql`not exists (${pending})`,
      ),
    )
    .for("update", { of: [billingCycles], skipLocked: true });
  for (const { cycle } of stale) {
    await tx
      .update(billingCycles)
      .set({ updatedAt: now })
      .where(
        and(eq(billingCycles.contractId, cycle.contractId), eq(billingCycles.cycle, cycle.cycle)),
      );
    const request = {
      contractId: cycle.contractId,
      cycle: cycle.cycle,
      attempt: cycle.attempts + 1,
    };
    await enqueue(tx, shopId, CHARGE_JOB, { ...request });
    result.stale.push(request);
  }

  // 4. Weg B: bezahlt, Bestellung in Shopify noch offen (Job gescheitert oder Webhook verloren)
  const orderPending = tx
    .select({ one: sql`1` })
    .from(jobs)
    .where(
      and(
        eq(jobs.type, PROVIDER_ORDER_JOB),
        inArray(jobs.status, ["queued", "running"]),
        sql`${jobs.payload}->>'contractId' = ${billingCycles.contractId}::text`,
        sql`(${jobs.payload}->>'cycle')::int = ${billingCycles.cycle}`,
      ),
    );
  const unsynced = await tx
    .select({ contractId: billingCycles.contractId, cycle: billingCycles.cycle })
    .from(billingCycles)
    .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
    .where(
      and(
        eq(billingCycles.status, "paid"),
        sql`${contracts.billingProvider} <> 'shopify'`,
        sql`${billingCycles.orderSyncedAt} is null`,
        lte(billingCycles.updatedAt, new Date(now.getTime() - STALE_CHARGE_MS)),
        sql`${billingCycles.paidAt} > ${now.toISOString()}::timestamptz - interval '30 days'`,
        sql`not exists (${orderPending})`,
      ),
    )
    .for("update", { of: [billingCycles], skipLocked: true });
  for (const c of unsynced) {
    await tx
      .update(billingCycles)
      .set({ updatedAt: now })
      .where(and(eq(billingCycles.contractId, c.contractId), eq(billingCycles.cycle, c.cycle)));
    await enqueue(tx, shopId, PROVIDER_ORDER_JOB, { contractId: c.contractId, cycle: c.cycle });
    result.orders++;
  }
  return result;
}

export interface ChargeContext {
  contract: Contract;
  cycle: BillingCycle;
  lines: (typeof contractLines.$inferSelect)[];
}

/**
 * Alles für die Abbuchung, Zyklus und Abo gesperrt bis zum Ende der Transaktion. null, wenn der
 * Auftrag veraltet ist (Zyklus nicht mehr in Abbuchung oder Versuch schon gewertet).
 */
export async function lockCharge(tx: Tx, request: ChargeRequest): Promise<ChargeContext | null> {
  const [row] = await tx
    .select({ cycle: billingCycles, contract: contracts })
    .from(billingCycles)
    .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
    .where(
      and(eq(billingCycles.contractId, request.contractId), eq(billingCycles.cycle, request.cycle)),
    )
    .for("update");
  if (!row || row.cycle.status !== "charging" || row.cycle.attempts + 1 !== request.attempt)
    return null;
  const lines = await tx
    .select()
    .from(contractLines)
    .where(eq(contractLines.contractId, request.contractId))
    .orderBy(asc(contractLines.position));
  return { ...row, lines };
}

/** Zyklus fällt aus, ohne abzubuchen (Abo nicht mehr aktiv, Regel 2) */
export async function skipCycle(
  tx: Tx,
  shopId: string,
  request: Pick<ChargeRequest, "contractId" | "cycle">,
  reason: string,
  now = new Date(),
): Promise<void> {
  await tx
    .update(billingCycles)
    .set({ status: "skipped", lastError: reason, retryAt: null, updatedAt: now })
    .where(
      and(eq(billingCycles.contractId, request.contractId), eq(billingCycles.cycle, request.cycle)),
    );
  await addEvent(tx, shopId, request.contractId, "skipped", { cycle: request.cycle, reason });
}

/** Billing Attempt in Shopify angelegt – für Nachfragen und den Admin */
export async function noteAttempt(
  tx: Tx,
  request: ChargeRequest,
  attemptGid: string,
): Promise<void> {
  await tx
    .update(billingCycles)
    .set({ shopifyBillingAttemptGid: attemptGid })
    .where(
      and(eq(billingCycles.contractId, request.contractId), eq(billingCycles.cycle, request.cycle)),
    );
}

/** Prepaid-Umstellung in Shopify erledigt (Abrechnung je Lieferung) */
export async function markPrepaidSwitched(
  tx: Tx,
  shopId: string,
  contractId: string,
  now: Date,
  details: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(contracts)
    .set({ prepaidSwitchedAt: now, updatedAt: now })
    .where(eq(contracts.id, contractId));
  await addEvent(tx, shopId, contractId, "prepaid_switched", details);
}

export type CompleteResult =
  | {
      status: "paid";
      shopifyContractGid: string | null;
      /** Neuer Termin; null = Abo ist mit dieser Lieferung zu Ende */
      nextBillingAt: Date | null;
      ended: boolean;
    }
  | { status: "already"; shopifyContractGid: string | null; nextBillingAt: Date | null }
  | null;

/**
 * Abbuchung erfolgreich (Webhook oder Nachfrage): Zyklus bezahlt, Lieferung zählen, nächsten
 * Termin setzen oder das Abo beenden. Idempotent – ein zweites Ergebnis ändert nichts mehr.
 * Eine späte Zahlung nach dem letzten Fehlversuch zählt trotzdem und setzt das Abo fort.
 */
export async function completeCycle(
  tx: Tx,
  shopId: string,
  input: { contractId: string; cycle: number; orderGid: string | null; attemptGid: string | null },
  now = new Date(),
): Promise<CompleteResult> {
  const [row] = await tx
    .select({ cycle: billingCycles, contract: contracts })
    .from(billingCycles)
    .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
    .where(
      and(eq(billingCycles.contractId, input.contractId), eq(billingCycles.cycle, input.cycle)),
    )
    .for("update");
  if (!row) return null;
  const { cycle, contract } = row;
  if (cycle.status === "paid")
    return {
      status: "already",
      shopifyContractGid: contract.shopifyContractGid,
      nextBillingAt: contract.nextBillingAt,
    };

  const late = cycle.status === "failed" || cycle.status === "skipped";
  // Ein anderer Zyklus kann offen sein, wenn die Zahlung sehr spät kam – dann zählt dieser hier,
  // der offene bleibt bestehen (der eindeutige Index erlaubt nur einen offenen je Abo).
  await tx
    .update(billingCycles)
    .set({
      status: "paid",
      paidAt: now,
      lastError: null,
      retryAt: null,
      shopifyOrderGid: input.orderGid ?? cycle.shopifyOrderGid,
      shopifyBillingAttemptGid: input.attemptGid ?? cycle.shopifyBillingAttemptGid,
      updatedAt: now,
    })
    .where(
      and(eq(billingCycles.contractId, cycle.contractId), eq(billingCycles.cycle, cycle.cycle)),
    );

  const deliveries = Math.max(contract.deliveries, cycle.cycle);
  const reactivate = late && (contract.status === "paused" || contract.status === "failed");
  const status = reactivate ? ("active" as const) : contract.status;
  const ended = isFinished({ ...contract, status, deliveries });
  const nextBillingAt = ended ? null : nextBillingAfter(contract.terms, cycle.dueAt, now);
  await tx
    .update(contracts)
    .set({
      deliveries,
      nextBillingAt,
      ...(reactivate ? { status: "active" as const, pausedUntil: null } : {}),
      updatedAt: now,
    })
    .where(eq(contracts.id, contract.id));
  await addEvent(tx, shopId, contract.id, "charged", {
    cycle: cycle.cycle,
    amount: cycle.amount,
    orderGid: input.orderGid,
    ...(late ? { late: true } : {}),
  });
  if (reactivate) {
    await addEvent(tx, shopId, contract.id, "resumed", {
      reason: "Zahlung nachträglich eingegangen",
    });
    await enqueue(tx, shopId, CONTRACT_STATUS_JOB, { contractId: contract.id, action: "activate" });
  }
  if (ended) {
    await endContract(
      tx,
      shopId,
      { ...contract, status, deliveries },
      status === "cancelled" ? "Gekündigt" : "Alle Lieferungen erfolgt",
      now,
    );
  }
  return { status: "paid", shopifyContractGid: contract.shopifyContractGid, nextBillingAt, ended };
}

export type FailResult =
  | { status: "retry"; retryAt: Date; firstFailure: boolean }
  | { status: "failed"; then: "pause" | "cancel"; firstFailure: boolean }
  | null;

/**
 * Abbuchung abgelehnt. Solange Versuche übrig sind (Einstellung retryDays, Vorgabe +3 und +7 Tage
 * nach dem Termin), wartet der Zyklus auf die Wiederholung; danach ist er „failed“ und das Abo
 * pausiert bzw. endet (Einstellung afterFailure). Idempotent je Versuch: Ein Ergebnis zum selben
 * Versuch (Webhook und Nachfrage) zählt nur einmal. null = nichts geändert.
 */
export async function failCycle(
  tx: Tx,
  shopId: string,
  input: ChargeRequest & { reason: string; code: string | null },
  now = new Date(),
): Promise<FailResult> {
  const [row] = await tx
    .select({ cycle: billingCycles, contract: contracts })
    .from(billingCycles)
    .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
    .where(
      and(eq(billingCycles.contractId, input.contractId), eq(billingCycles.cycle, input.cycle)),
    )
    .for("update");
  if (!row) return null;
  const { cycle, contract } = row;
  if (cycle.status !== "charging" && cycle.status !== "scheduled") return null;
  if (cycle.attempts >= input.attempt) return null;

  const settings = await getShopSettings(tx, shopId);
  const where = and(
    eq(billingCycles.contractId, cycle.contractId),
    eq(billingCycles.cycle, cycle.cycle),
  );
  const next = retryAt(settings.retryDays, cycle.dueAt, input.attempt, now);
  const firstFailure = input.attempt === 1;
  const details = {
    cycle: cycle.cycle,
    attempt: input.attempt,
    reason: input.reason,
    code: input.code,
  };

  if (next) {
    await tx
      .update(billingCycles)
      .set({
        status: "scheduled",
        attempts: input.attempt,
        lastError: input.reason,
        retryAt: next,
        updatedAt: now,
      })
      .where(where);
    await addEvent(tx, shopId, contract.id, "payment_failed", {
      ...details,
      retryAt: next.toISOString(),
    });
    await enqueueMail(tx, shopId, {
      contractId: contract.id,
      template: "subscription_payment_failed",
      key: `payment_failed:${cycle.cycle}:${input.attempt}`,
      recipient: contract.email,
      data: { cycle: cycle.cycle, amount: cycle.amount, final: false, retryAt: next.toISOString() },
    });
    return { status: "retry", retryAt: next, firstFailure };
  }

  await tx
    .update(billingCycles)
    .set({
      status: "failed",
      attempts: input.attempt,
      lastError: input.reason,
      retryAt: null,
      updatedAt: now,
    })
    .where(where);
  const cancel = settings.afterFailure === "cancel";
  if (contract.status === "active" || contract.status === "cancelled") {
    await tx
      .update(contracts)
      .set(
        cancel
          ? { status: "failed", nextBillingAt: null, updatedAt: now }
          : { status: "paused", pausedUntil: null, updatedAt: now },
      )
      .where(eq(contracts.id, contract.id));
    if (contract.shopifyContractGid) {
      await enqueue(tx, shopId, CONTRACT_STATUS_JOB, {
        contractId: contract.id,
        action: cancel ? "fail" : "pause",
      });
    }
  }
  await addEvent(tx, shopId, contract.id, "payment_failed", {
    ...details,
    final: true,
    then: cancel ? "beendet" : "pausiert",
  });
  await enqueueMail(tx, shopId, {
    contractId: contract.id,
    template: "subscription_payment_failed",
    key: `payment_failed:${cycle.cycle}:${input.attempt}`,
    recipient: contract.email,
    data: { cycle: cycle.cycle, amount: cycle.amount, final: true },
  });
  return { status: "failed", then: cancel ? "cancel" : "pause", firstFailure };
}

/** Status eines Shopify-Vertrags (SubscriptionContractSubscriptionStatus) */
export type ShopifyContractStatus =
  "ACTIVE" | "PAUSED" | "CANCELLED" | "EXPIRED" | "FAILED" | "STALE";

/**
 * Änderung in Shopify (Webhook subscription_contracts/update, z. B. Händler pausiert oder kündigt
 * im Shopify-Admin, Vertrag läuft über maxCycles aus) in die App übernehmen. Eigene Änderungen
 * (Job contract_status) kommen hier als „schon so“ an und ändern nichts. Gibt die Änderung zurück.
 */
export async function mirrorShopifyStatus(
  tx: Tx,
  shopId: string,
  input: { contractGid: string; status: string; nextBillingDate: string | null },
  now = new Date(),
): Promise<string | null> {
  const [contract] = await tx
    .select()
    .from(contracts)
    .where(eq(contracts.shopifyContractGid, input.contractGid))
    .for("update");
  if (!contract) return null;
  const open = and(
    eq(billingCycles.contractId, contract.id),
    eq(billingCycles.status, "scheduled"),
  );

  switch (input.status) {
    case "CANCELLED":
    case "EXPIRED":
    case "STALE": {
      if (contract.status === "ended") return null;
      await tx
        .update(contracts)
        .set({
          status: "ended",
          nextBillingAt: null,
          cancelledAt: contract.cancelledAt ?? now,
          updatedAt: now,
        })
        .where(eq(contracts.id, contract.id));
      // Noch nicht abgebuchte Zyklen fallen weg; eine laufende Abbuchung bekommt ihr Ergebnis noch
      await tx
        .update(billingCycles)
        .set({ status: "skipped", lastError: "In Shopify beendet", updatedAt: now })
        .where(open);
      await addEvent(tx, shopId, contract.id, "ended", { reason: `Shopify: ${input.status}` });
      return "ended";
    }
    case "PAUSED": {
      if (contract.status !== "active" && contract.status !== "cancelled") return null;
      await tx
        .update(contracts)
        .set({ status: "paused", pausedUntil: null, updatedAt: now })
        .where(eq(contracts.id, contract.id));
      await tx
        .update(billingCycles)
        .set({ status: "skipped", lastError: "In Shopify pausiert", updatedAt: now })
        .where(open);
      await addEvent(tx, shopId, contract.id, "paused", { by: "shopify" });
      return "paused";
    }
    case "FAILED": {
      if (contract.status === "failed" || contract.status === "ended") return null;
      await tx
        .update(contracts)
        .set({ status: "failed", nextBillingAt: null, updatedAt: now })
        .where(eq(contracts.id, contract.id));
      await tx
        .update(billingCycles)
        .set({ status: "skipped", lastError: "In Shopify fehlgeschlagen", updatedAt: now })
        .where(open);
      await addEvent(tx, shopId, contract.id, "failed", { by: "shopify" });
      return "failed";
    }
    case "ACTIVE": {
      if (contract.status !== "paused" && contract.status !== "failed") return null;
      // Nie in der Vergangenheit – sonst würde die Fortsetzung sofort abbuchen
      const shopify = input.nextBillingDate ? new Date(input.nextBillingDate) : null;
      const own = contract.nextBillingAt;
      const next =
        shopify && shopify > now
          ? shopify
          : own && own > now
            ? own
            : own
              ? nextBillingAfter(contract.terms, own, now)
              : null;
      await tx
        .update(contracts)
        .set({
          status: "active",
          pausedUntil: null,
          nextBillingAt: next,
          updatedAt: now,
        })
        .where(eq(contracts.id, contract.id));
      await addEvent(tx, shopId, contract.id, "resumed", { by: "shopify" });
      return "active";
    }
    default:
      return null;
  }
}

/** Weg B: Zahlung beim Anbieter angelegt (Adyen pspReference, GoCardless PM…, PayPal Capture) */
export async function noteProviderPayment(
  tx: Tx,
  request: Pick<ChargeRequest, "contractId" | "cycle">,
  paymentId: string,
): Promise<void> {
  await tx
    .update(billingCycles)
    .set({ providerPaymentId: paymentId })
    .where(
      and(eq(billingCycles.contractId, request.contractId), eq(billingCycles.cycle, request.cycle)),
    );
}

/** Zyklus mit Abo (für die Bestellung in Shopify nach einer Zahlung über Weg B) */
export async function getCycle(
  tx: Tx,
  request: Pick<ChargeRequest, "contractId" | "cycle">,
): Promise<ChargeContext | null> {
  const [row] = await tx
    .select({ cycle: billingCycles, contract: contracts })
    .from(billingCycles)
    .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
    .where(
      and(eq(billingCycles.contractId, request.contractId), eq(billingCycles.cycle, request.cycle)),
    );
  if (!row) return null;
  const lines = await tx
    .select()
    .from(contractLines)
    .where(eq(contractLines.contractId, request.contractId))
    .orderBy(asc(contractLines.position));
  return { ...row, lines };
}

/** Zyklus zu einer Zahlung beim Anbieter (Rücklastschrift ohne eigene Referenz im Webhook) */
export async function findCycleByProviderPayment(
  tx: Tx,
  paymentId: string,
): Promise<Pick<ChargeRequest, "contractId" | "cycle"> | null> {
  const [row] = await tx
    .select({ contractId: billingCycles.contractId, cycle: billingCycles.cycle })
    .from(billingCycles)
    .where(eq(billingCycles.providerPaymentId, paymentId));
  return row ?? null;
}

/** Weg B: Bestellung in Shopify angelegt, Zahlung eingetragen, `payment-ok` gesetzt */
export async function markOrderSynced(
  tx: Tx,
  shopId: string,
  request: Pick<ChargeRequest, "contractId" | "cycle">,
  orderGid: string,
  now = new Date(),
  details: Record<string, unknown> = {},
): Promise<void> {
  await tx
    .update(billingCycles)
    .set({ shopifyOrderGid: orderGid, orderSyncedAt: now, updatedAt: now })
    .where(
      and(eq(billingCycles.contractId, request.contractId), eq(billingCycles.cycle, request.cycle)),
    );
  await addEvent(tx, shopId, request.contractId, "order_created", {
    cycle: request.cycle,
    orderGid,
    ...details,
  });
}

/**
 * Rücklastschrift bzw. Chargeback nach einer bezahlten Lieferung (Konzept §2: Sperre der nächsten
 * Lieferung, Meldung). Das Abo wird pausiert, der Kunde bekommt eine Mail, im Verlauf steht der
 * Grund. Mandat bzw. Token bleiben unberührt (Regel 3). Idempotent: true = neu vermerkt.
 */
export async function chargebackCycle(
  tx: Tx,
  shopId: string,
  input: Pick<ChargeRequest, "contractId" | "cycle"> & { reason: string; code: string | null },
  now = new Date(),
): Promise<boolean> {
  const [row] = await tx
    .select({ cycle: billingCycles, contract: contracts })
    .from(billingCycles)
    .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
    .where(
      and(eq(billingCycles.contractId, input.contractId), eq(billingCycles.cycle, input.cycle)),
    )
    .for("update");
  if (!row || row.cycle.chargedBackAt) return false;
  const { cycle, contract } = row;
  await tx
    .update(billingCycles)
    .set({ chargedBackAt: now, lastError: input.reason, updatedAt: now })
    .where(
      and(eq(billingCycles.contractId, cycle.contractId), eq(billingCycles.cycle, cycle.cycle)),
    );
  // Noch nicht abgebuchter nächster Zyklus fällt weg, das Abo ruht bis zur Klärung
  await tx
    .update(billingCycles)
    .set({ status: "skipped", lastError: "Rücklastschrift", updatedAt: now })
    .where(and(eq(billingCycles.contractId, contract.id), eq(billingCycles.status, "scheduled")));
  if (contract.status === "active" || contract.status === "cancelled") {
    await tx
      .update(contracts)
      .set({ status: "paused", pausedUntil: null, updatedAt: now })
      .where(eq(contracts.id, contract.id));
    if (contract.shopifyContractGid)
      await enqueue(tx, shopId, CONTRACT_STATUS_JOB, { contractId: contract.id, action: "pause" });
  }
  await addEvent(tx, shopId, contract.id, "chargeback", {
    cycle: cycle.cycle,
    amount: cycle.amount,
    reason: input.reason,
    code: input.code,
  });
  await enqueueMail(tx, shopId, {
    contractId: contract.id,
    template: "subscription_chargeback",
    key: `chargeback:${cycle.cycle}`,
    recipient: contract.email,
    data: { cycle: cycle.cycle, amount: cycle.amount, reason: input.reason },
  });
  return true;
}
