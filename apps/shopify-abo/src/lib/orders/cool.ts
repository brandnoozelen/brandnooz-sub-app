import { coolReady } from "@bnz-abo/core";
import {
  mailVouchersWhenComplete,
  markVoucherCreated,
  markVoucherFailed,
  openVouchers,
  orderModuleSettings,
  type Tx,
} from "@bnz-abo/db";
import { z } from "zod";
import type { AdminClient } from "../shopify/admin-api";
import { COOL_VOUCHER_JOB } from "./order-tags";

export { COOL_VOUCHER_JOB };

/*
 * Cool-Pakete (A8): je Box ein Rabattcode in Shopify, nur für den Käufer (context.customers),
 * einmal einlösbar, nur auf die Kollektion der Cool Boxen, gültig bis Kaufdatum + N Jahre.
 * Sind alle Codes einer Bestellung angelegt, geht eine Mail mit den Codes in den Ausgang.
 */

export const coolVoucherPayload = z.object({
  /** null = alle offenen Gutscheine (Knopf „Erneut versuchen“ im Admin) */
  orderGid: z
    .string()
    .regex(/^gid:\/\/shopify\/Order\/\d+$/)
    .nullish(),
});
export type CoolVoucherJob = z.infer<typeof coolVoucherPayload>;

const CREATE = /* GraphQL */ `
  mutation AboCoolVoucher($input: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $input) {
      codeDiscountNode {
        id
      }
      userErrors {
        field
        code
        message
      }
    }
  }
`;

const BY_CODE = /* GraphQL */ `
  query AboCoolVoucherByCode($code: String!) {
    codeDiscountNodeByCode(code: $code) {
      id
    }
  }
`;

interface CreateData {
  discountCodeBasicCreate: {
    codeDiscountNode: { id: string } | null;
    userErrors: { field: string[] | null; code: string | null; message: string }[];
  };
}

/** Cent → Decimal-String für die Admin-API */
export const decimal = (cents: number) => (cents / 100).toFixed(2);

export function voucherInput(
  v: { code: string; customerGid: string; expiresAt: Date },
  amount: number,
  cool: {
    collectionGid: string;
    combinesWithProduct: boolean;
    combinesWithOrder: boolean;
    combinesWithShipping: boolean;
  },
  now: Date,
) {
  return {
    title: `Cool-Gutschein ${v.code}`,
    code: v.code,
    startsAt: now.toISOString(),
    endsAt: v.expiresAt.toISOString(),
    context: { customers: { add: [v.customerGid] } },
    customerGets: {
      value: { discountAmount: { amount: decimal(amount), appliesOnEachItem: false } },
      items: { collections: { add: [cool.collectionGid] } },
      appliesOnOneTimePurchase: true,
      appliesOnSubscription: false,
    },
    combinesWith: {
      productDiscounts: cool.combinesWithProduct,
      orderDiscounts: cool.combinesWithOrder,
      shippingDiscounts: cool.combinesWithShipping,
    },
    usageLimit: 1,
    appliesOncePerCustomer: true,
  };
}

export async function runCoolVouchers(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  job: CoolVoucherJob,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const { cool } = await orderModuleSettings(tx, shopId);
  const open = await openVouchers(tx, job.orderGid ?? null);
  const notReady = coolReady(cool);
  let created = 0;
  let failed = 0;
  const orders = new Set<string>();
  for (const v of open) {
    const amount = v.amount ?? cool.voucherValue;
    if (notReady || !cool.collectionGid || !amount) {
      await markVoucherFailed(tx, v.id, notReady ?? "Wert je Gutschein fehlt.");
      failed++;
      continue;
    }
    const r = await admin.graphql<CreateData>(CREATE, {
      input: voucherInput(v, amount, { ...cool, collectionGid: cool.collectionGid }, now),
    });
    const node = r.discountCodeBasicCreate.codeDiscountNode;
    const errors = r.discountCodeBasicCreate.userErrors;
    if (node) {
      await markVoucherCreated(tx, v.id, node.id, amount, now);
      created++;
      orders.add(v.orderGid);
      continue;
    }
    // Code gibt es schon (z. B. Job nach Zeitüberschreitung wiederholt): vorhandenen übernehmen
    if (errors.some((e) => e.code === "TAKEN" || /taken|already|vergeben/i.test(e.message))) {
      const found = await admin.graphql<{ codeDiscountNodeByCode: { id: string } | null }>(
        BY_CODE,
        { code: v.code },
      );
      if (found.codeDiscountNodeByCode) {
        await markVoucherCreated(tx, v.id, found.codeDiscountNodeByCode.id, amount, now);
        created++;
        orders.add(v.orderGid);
        continue;
      }
    }
    await markVoucherFailed(
      tx,
      v.id,
      errors.map((e) => e.message).join("; ") || "Unbekannter Fehler",
    );
    failed++;
  }
  let mails = 0;
  for (const orderGid of orders) if (await mailVouchersWhenComplete(tx, shopId, orderGid)) mails++;
  return { open: open.length, created, failed, mails };
}
