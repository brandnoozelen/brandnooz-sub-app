"use server";

import {
  ADMIN_BULK_LIMIT,
  PAYMENT_UPDATE_JOB,
  PortalError,
  cancelByMerchant,
  decideCancellation,
  enqueueJob,
  listContracts,
  noteMerchantAction,
  pauseByMerchant,
  previewBulk,
  requestRefund,
  rescheduleByMerchant,
  resumeByMerchant,
  retryNow,
  withShop,
  type AdminChange,
  type Staff,
  type Tx,
} from "@bnz-abo/db";
import { z } from "zod";
import { authAction, field, type ActionResult } from "@/lib/action-auth";
import { ADMIN_BULK_JOB, REFUND_JOB, afterAdminChange, bulkActionSchema } from "@/lib/admin/jobs";
import { contractsCsv, parseAmount, parseFilter } from "@/lib/admin/filters";
import { db } from "@/lib/db";

/*
 * Aktionen im Admin (A7). Jede prüft das Session-Token, läuft im Shop-Kontext (RLS) und zieht
 * Änderungen per Job in Shopify nach. Fachliche Fehler (PortalError) kommen als Meldung zurück.
 */

type Ctx = { shopId: string; staffId: string | null };

async function run(
  formData: FormData,
  fn: (tx: Tx, ctx: Ctx, staff: Staff) => Promise<ActionResult>,
): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  try {
    return await withShop(db(), ctx.shopId, (tx) => fn(tx, ctx, { staffId: ctx.staffId }));
  } catch (error) {
    if (error instanceof PortalError) return { ok: false, message: error.message };
    throw error;
  }
}

const done = async (tx: Tx, shopId: string, change: AdminChange): Promise<ActionResult> => {
  await afterAdminChange(tx, shopId, change);
  return { ok: true, message: change.message };
};

const uuid = z.uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function parseId(value: string): string {
  const id = uuid.safeParse(value);
  if (!id.success) throw new PortalError("Abo nicht gefunden.");
  return id.data;
}

function parseDay(value: string): string {
  const d = day.safeParse(value);
  if (!d.success) throw new PortalError("Bitte ein Datum wählen.");
  return d.data;
}

/** Einzelaktion auf der Detailseite (Feld „op“) */
export async function contractAction(formData: FormData): Promise<ActionResult> {
  const get = field(formData);
  return run(formData, async (tx, ctx, staff) => {
    const id = parseId(get("id"));
    switch (get("op")) {
      case "pause":
        return done(tx, ctx.shopId, await pauseByMerchant(tx, ctx.shopId, id, staff));
      case "resume":
        return done(
          tx,
          ctx.shopId,
          await resumeByMerchant(tx, ctx.shopId, id, parseDay(get("day")), staff),
        );
      case "reschedule":
        return done(
          tx,
          ctx.shopId,
          await rescheduleByMerchant(tx, ctx.shopId, id, parseDay(get("day")), staff),
        );
      case "cancel": {
        const mode = get("mode") === "now" ? "now" : "regular";
        const reason = get("reason").trim().slice(0, 500);
        if (mode === "now" && reason === "")
          return {
            ok: false,
            message: "Bitte einen Grund angeben – sofort beenden ist die Ausnahme.",
            fieldErrors: { reason: "Grund fehlt" },
          };
        return done(
          tx,
          ctx.shopId,
          await cancelByMerchant(tx, ctx.shopId, id, mode, reason, staff),
        );
      }
      case "retry":
        return done(tx, ctx.shopId, await retryNow(tx, ctx.shopId, id, staff));
      case "paymentUpdate": {
        const contract = await noteMerchantAction(
          tx,
          ctx.shopId,
          id,
          "payment_update_requested",
          staff,
        );
        if (contract.billingProvider !== "shopify" || !contract.shopifyContractGid)
          throw new PortalError(
            "Die Update-Mail gibt es nur für Abos, die über Shopify abbuchen (Weg A).",
          );
        await enqueueJob(tx, {
          shopId: ctx.shopId,
          type: PAYMENT_UPDATE_JOB,
          payload: { contractId: id },
        });
        return { ok: true, message: "Shopify schickt dem Kunden die Mail zur Zahlungsart." };
      }
      default:
        return { ok: false, message: "Unbekannte Aktion." };
    }
  });
}

/** Kündigung aus dem Kündigungsbutton übernehmen oder ablehnen */
export async function decideCancellationAction(formData: FormData): Promise<ActionResult> {
  const get = field(formData);
  return run(formData, async (tx, ctx, staff) => {
    const id = parseId(get("cancellationId"));
    const decision = get("decision") === "rejected" ? "rejected" : "accepted";
    const numberText = get("number").trim();
    const number = numberText === "" ? null : Number(numberText);
    if (number !== null && (!Number.isInteger(number) || number < 1))
      return { ok: false, message: "Bitte eine gültige Abo-Nummer angeben." };
    const result = await decideCancellation(
      tx,
      ctx.shopId,
      id,
      decision,
      get("note").slice(0, 1000),
      number,
      staff,
    );
    if (result.change) await afterAdminChange(tx, ctx.shopId, result.change);
    return { ok: true, message: result.message };
  });
}

/** Erstattung einer Abbuchung bei Weg B beauftragen */
export async function refundAction(formData: FormData): Promise<ActionResult> {
  const get = field(formData);
  return run(formData, async (tx, ctx, staff) => {
    const amount = parseAmount(get("amount"));
    if (amount === null || amount === 0)
      return {
        ok: false,
        message: "Bitte einen Betrag angeben, z. B. 12,50.",
        fieldErrors: { amount: "Ungültiger Betrag" },
      };
    const cycle = Number(get("cycle"));
    if (!Number.isInteger(cycle) || cycle < 1) return { ok: false, message: "Lieferung fehlt." };
    const refund = await requestRefund(
      tx,
      ctx.shopId,
      { contractId: parseId(get("id")), cycle, amount, reason: get("reason") },
      staff,
    );
    await enqueueJob(tx, {
      shopId: ctx.shopId,
      type: REFUND_JOB,
      payload: { refundId: refund.id },
    });
    return { ok: true, message: "Erstattung beauftragt. Das Ergebnis steht gleich im Verlauf." };
  });
}

function parseBulk(formData: FormData) {
  const get = field(formData);
  const ids = formData
    .getAll("ids")
    .filter((v): v is string => typeof v === "string" && uuid.safeParse(v).success);
  const bulk = bulkActionSchema.safeParse({
    action: get("action"),
    day: get("day"),
    days: get("days"),
    reason: get("reason"),
  });
  return { ids, bulk };
}

/** Vorschau der Massenaktion: was mit jedem gewählten Abo passiert */
export async function previewBulkAction(formData: FormData): Promise<ActionResult> {
  const { ids, bulk } = parseBulk(formData);
  if (ids.length === 0) return { ok: false, message: "Bitte Abos auswählen." };
  if (ids.length > ADMIN_BULK_LIMIT)
    return { ok: false, message: `Höchstens ${ADMIN_BULK_LIMIT} Abos auf einmal.` };
  if (!bulk.success)
    return { ok: false, message: bulk.error.issues[0]?.message ?? "Eingabe prüfen." };
  return run(formData, async (tx) => {
    const rows = await previewBulk(tx, ids, bulk.data);
    const ok = rows.filter((r) => r.ok).length;
    return {
      ok: true,
      message: `${ok} von ${rows.length} Abos werden geändert.`,
      data: rows,
    };
  });
}

/** Massenaktion als Job einreihen (läuft im Hintergrund, je Abo für sich) */
export async function runBulkAction(formData: FormData): Promise<ActionResult> {
  const { ids, bulk } = parseBulk(formData);
  if (ids.length === 0) return { ok: false, message: "Bitte Abos auswählen." };
  if (ids.length > ADMIN_BULK_LIMIT)
    return { ok: false, message: `Höchstens ${ADMIN_BULK_LIMIT} Abos auf einmal.` };
  if (!bulk.success)
    return { ok: false, message: bulk.error.issues[0]?.message ?? "Eingabe prüfen." };
  return run(formData, async (tx, ctx) => {
    await enqueueJob(tx, {
      shopId: ctx.shopId,
      type: ADMIN_BULK_JOB,
      payload: { ids, bulk: bulk.data, staffId: ctx.staffId },
    });
    return {
      ok: true,
      message: `Massenaktion für ${ids.length} Abos gestartet. Seite in einer Minute neu laden.`,
    };
  });
}

/** CSV der Liste mit denselben Filtern (Feld „query“ = Query-String der Liste) */
export async function exportCsvAction(formData: FormData): Promise<ActionResult> {
  const query = new URLSearchParams(field(formData)("query"));
  const filter = parseFilter(Object.fromEntries(query));
  return run(formData, async (tx) => {
    const rows = await listContracts(tx, filter, new Date(), 20_000);
    return { ok: true, message: `${rows.length} Abos exportiert.`, data: contractsCsv(rows) };
  });
}
