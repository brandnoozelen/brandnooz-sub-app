/*
 * Brandnooz-Module (A8): Bestell-Tags für easyDHL und Cool-Gutscheine. Neu in der Abo-App (kein
 * Vorbild in wawisys). Shopify-Aufrufe macht die App; hier stehen Einstellungen, Zuordnung der
 * Bestellung zu Abos und die Gutscheine.
 */
import {
  DEFAULT_COOL,
  DEFAULT_ORDER_TAGS,
  voucherExpiry,
  vouchersForOrder,
  type CoolSettings,
  type OrderTagSettings,
} from "@bnz-abo/core";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "../client.js";
import {
  billingCycles,
  contracts,
  coolPackages,
  coolVouchers,
  plans,
  shopSettings,
} from "../schema/index.js";
import { getShopSettings } from "./editions.js";
import { enqueueMail } from "./renewals.js";

/* ---- Einstellungen ---- */

/** Gespeicherte Werte über den Vorgaben – neue Felder späterer Versionen haben so immer einen Wert */
export async function orderModuleSettings(
  tx: Tx,
  shopId: string,
): Promise<{ tags: OrderTagSettings; cool: CoolSettings; alertEmail: string | null }> {
  const s = await getShopSettings(tx, shopId);
  return {
    tags: {
      ...DEFAULT_ORDER_TAGS,
      ...s.orderTags,
      primeSource: { ...DEFAULT_ORDER_TAGS.primeSource, ...s.orderTags.primeSource },
      alcoholSource: { ...DEFAULT_ORDER_TAGS.alcoholSource, ...s.orderTags.alcoholSource },
    },
    cool: { ...DEFAULT_COOL, ...s.cool },
    alertEmail: s.alertEmail,
  };
}

export async function saveOrderTagSettings(
  tx: Tx,
  shopId: string,
  tags: OrderTagSettings,
): Promise<void> {
  await getShopSettings(tx, shopId);
  await tx.update(shopSettings).set({ orderTags: tags, updatedAt: new Date() });
}

export async function saveCoolSettings(tx: Tx, shopId: string, cool: CoolSettings): Promise<void> {
  await getShopSettings(tx, shopId);
  await tx.update(shopSettings).set({ cool, updatedAt: new Date() });
}

/* ---- Zuordnung einer Bestellung ---- */

export interface OrderContext {
  /** Abo zur Bestellung (Lieferung eines Abos) */
  contract: { id: string; gift: boolean } | null;
  /** Kunde hat ein laufendes Abo (aktiv, pausiert, gekündigt bis zum Ende) */
  customerSubscribed: boolean;
  /** Ein Selling Plan der Bestellung gehört zu einem Geschenk-Plan */
  giftPlan: boolean;
}

/**
 * Was die App über die Bestellung weiß: das Abo (angegeben oder über den Zyklus mit dieser
 * Bestellung), laufende Abos des Kunden und Geschenk-Pläne der Abo-Positionen.
 */
export async function orderContext(
  tx: Tx,
  input: {
    orderGid: string;
    contractId: string | null;
    customerGid: string | null;
    sellingPlanGids: string[];
  },
): Promise<OrderContext> {
  let contract: OrderContext["contract"] = null;
  const byId = input.contractId
    ? await tx
        .select({ id: contracts.id, giftInfo: contracts.giftInfo, terms: contracts.terms })
        .from(contracts)
        .where(eq(contracts.id, input.contractId))
    : await tx
        .select({ id: contracts.id, giftInfo: contracts.giftInfo, terms: contracts.terms })
        .from(billingCycles)
        .innerJoin(contracts, eq(contracts.id, billingCycles.contractId))
        .where(eq(billingCycles.shopifyOrderGid, input.orderGid))
        .limit(1);
  if (byId[0])
    contract = {
      id: byId[0].id,
      gift: byId[0].giftInfo !== null || byId[0].terms.prepaid?.after === "end",
    };
  const [running] = input.customerGid
    ? await tx
        .select({ id: contracts.id })
        .from(contracts)
        .where(
          and(
            eq(contracts.shopifyCustomerGid, input.customerGid),
            inArray(contracts.status, ["active", "paused", "cancelled"]),
          ),
        )
        .limit(1)
    : [];
  const [gift] = input.sellingPlanGids.length
    ? await tx
        .select({ id: plans.id })
        .from(plans)
        .where(and(inArray(plans.shopifyPlanGid, input.sellingPlanGids), eq(plans.isGift, true)))
        .limit(1)
    : [];
  return { contract, customerSubscribed: Boolean(running), giftPlan: Boolean(gift) };
}

/* ---- Cool-Pakete ---- */

export type CoolPackage = typeof coolPackages.$inferSelect;
export type CoolVoucher = typeof coolVouchers.$inferSelect;

export async function listCoolPackages(tx: Tx): Promise<CoolPackage[]> {
  return tx
    .select()
    .from(coolPackages)
    .orderBy(asc(coolPackages.vouchers), asc(coolPackages.title));
}

/** Pakete ersetzen (Liste aus dem Admin) */
export async function saveCoolPackages(
  tx: Tx,
  shopId: string,
  list: { variantGid: string; title: string; vouchers: number }[],
): Promise<void> {
  await tx.delete(coolPackages);
  if (list.length > 0) await tx.insert(coolPackages).values(list.map((p) => ({ shopId, ...p })));
}

/**
 * Gutscheine zu einer bezahlten Bestellung vormerken: je Box ein Code mit Ablauf. Ein zweiter Lauf
 * zur selben Bestellung legt nichts doppelt an. Ergebnis: Zahl der Gutscheine der Bestellung, die
 * noch nicht in Shopify angelegt sind.
 */
export async function planCoolVouchers(
  tx: Tx,
  shopId: string,
  order: {
    orderGid: string;
    orderName: string;
    customerGid: string;
    email: string;
    purchasedAt: Date;
    lines: { variantGid: string | null; quantity: number }[];
  },
  makeCode: (prefix: string) => string,
): Promise<{ total: number; open: number }> {
  const packages = new Map((await listCoolPackages(tx)).map((p) => [p.variantGid, p.vouchers]));
  const total = vouchersForOrder(order.lines, packages);
  if (total === 0) return { total: 0, open: 0 };
  const { cool } = await orderModuleSettings(tx, shopId);
  const expiresAt = voucherExpiry(order.purchasedAt, cool.validityYears);
  for (let position = 1; position <= total; position++) {
    // Code-Kollision (sehr selten): mit neuem Code wiederholen
    for (let attempt = 0; attempt < 5; attempt++) {
      const inserted = await tx
        .insert(coolVouchers)
        .values({
          shopId,
          orderGid: order.orderGid,
          orderName: order.orderName,
          position,
          customerGid: order.customerGid,
          email: order.email.trim().toLowerCase(),
          code: makeCode(cool.prefix),
          amount: cool.voucherValue,
          expiresAt,
        })
        .onConflictDoNothing()
        .returning({ id: coolVouchers.id });
      if (inserted.length > 0) break;
      const [exists] = await tx
        .select({ id: coolVouchers.id })
        .from(coolVouchers)
        .where(and(eq(coolVouchers.orderGid, order.orderGid), eq(coolVouchers.position, position)));
      if (exists) break;
    }
  }
  const [open] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(coolVouchers)
    .where(
      and(eq(coolVouchers.orderGid, order.orderGid), sql`${coolVouchers.status} <> 'created'`),
    );
  return { total, open: open?.n ?? 0 };
}

/** Noch nicht angelegte Gutscheine (einer Bestellung oder alle), gesperrt für den Job */
export async function openVouchers(tx: Tx, orderGid: string | null, limit = 200) {
  return tx
    .select()
    .from(coolVouchers)
    .where(
      and(
        orderGid ? eq(coolVouchers.orderGid, orderGid) : undefined,
        sql`${coolVouchers.status} <> 'created'`,
      ),
    )
    .orderBy(asc(coolVouchers.createdAt), asc(coolVouchers.position))
    .limit(limit)
    .for("update", { skipLocked: true });
}

export async function markVoucherCreated(
  tx: Tx,
  id: string,
  discountGid: string,
  amount: number,
  now = new Date(),
): Promise<void> {
  await tx
    .update(coolVouchers)
    .set({ status: "created", discountGid, amount, error: null, createdInShopifyAt: now })
    .where(eq(coolVouchers.id, id));
}

export async function markVoucherFailed(tx: Tx, id: string, error: string): Promise<void> {
  await tx
    .update(coolVouchers)
    .set({ status: "failed", error: error.slice(0, 500) })
    .where(eq(coolVouchers.id, id));
}

/**
 * Sind alle Gutscheine der Bestellung angelegt, geht die Mail mit allen Codes in den Ausgang
 * (einmal je Bestellung). true = Mail neu angelegt.
 */
export async function mailVouchersWhenComplete(
  tx: Tx,
  shopId: string,
  orderGid: string,
): Promise<boolean> {
  const rows = await tx
    .select()
    .from(coolVouchers)
    .where(eq(coolVouchers.orderGid, orderGid))
    .orderBy(asc(coolVouchers.position));
  if (rows.length === 0 || rows.some((r) => r.status !== "created")) return false;
  const first = rows[0]!;
  return enqueueMail(tx, shopId, {
    contractId: null,
    template: "cool_vouchers",
    key: `cool:${orderGid}`,
    recipient: first.email,
    data: {
      orderName: first.orderName,
      codes: rows.map((r) => r.code),
      amount: first.amount,
      expiresAt: first.expiresAt.toISOString(),
    },
  });
}

export const VOUCHER_STATUSES = ["pending", "created", "failed"] as const;

/** Gutscheine im Admin: Suche nach Code, E-Mail oder Bestellung; neueste zuerst */
export async function listVouchers(
  tx: Tx,
  filter: { q?: string; status?: (typeof VOUCHER_STATUSES)[number] } = {},
  limit = 200,
): Promise<CoolVoucher[]> {
  const q = filter.q?.trim().toLowerCase();
  const like = q ? `%${q.replace(/[%_\\]/g, "\\$&")}%` : null;
  return tx
    .select()
    .from(coolVouchers)
    .where(
      and(
        filter.status ? eq(coolVouchers.status, filter.status) : undefined,
        like
          ? sql`(lower(${coolVouchers.code}) like ${like} or ${coolVouchers.email} like ${like}
              or lower(${coolVouchers.orderName}) like ${like})`
          : undefined,
      ),
    )
    .orderBy(desc(coolVouchers.createdAt), asc(coolVouchers.position))
    .limit(limit);
}

export async function voucherCounts(tx: Tx): Promise<Record<string, number>> {
  const rows = await tx
    .select({ status: coolVouchers.status, n: sql<number>`count(*)::int` })
    .from(coolVouchers)
    .groupBy(coolVouchers.status);
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}
