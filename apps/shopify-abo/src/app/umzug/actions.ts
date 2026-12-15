"use server";

import { berlinDay, readEditionMapping, readOfferMapping } from "@bnz-abo/core";
import {
  activateBatch,
  enqueueJob,
  importMigration,
  MigrationError,
  resetRefChecks,
  retryShopify,
  saveEditionMapping,
  saveOfferMapping,
  startUndo,
  withShop,
} from "@bnz-abo/db";
import { z } from "zod";
import { authAction, field, type ActionResult } from "@/lib/action-auth";
import { db, keyring } from "@/lib/db";
import {
  MIGRATION_REFS_JOB,
  MIGRATION_SHOPIFY_JOB,
  MIGRATION_UNDO_JOB,
} from "@/lib/migration/jobs";
import { checkFile, fileText, shortReport, uploadSchema } from "@/lib/migration/upload";
import { PORTAL_SYNC_JOB } from "@/lib/portal/shopify-sync";

/** Zuordnung Box → Variante (zuordnung-varianten.csv) oder Angebot → Plan (zuordnung-plaene.csv) */
export async function saveMappingAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const kind = field(formData)("kind");
  const file = await fileText(formData);
  if (!file.ok) return file;
  if (kind === "editions") {
    const { entries, problems } = readEditionMapping(file.text);
    if (problems.length > 0)
      return { ok: false, message: `Zeile ${problems[0]!.row}: ${problems[0]!.message}` };
    const n = await withShop(db(), ctx.shopId, (tx) => saveEditionMapping(tx, ctx.shopId, entries));
    return { ok: true, message: `${n} Box-Zuordnungen gespeichert.` };
  }
  if (kind === "offers") {
    const { entries, problems } = readOfferMapping(file.text);
    if (problems.length > 0)
      return { ok: false, message: `Zeile ${problems[0]!.row}: ${problems[0]!.message}` };
    const r = await withShop(db(), ctx.shopId, (tx) => saveOfferMapping(tx, ctx.shopId, entries));
    return {
      ok: true,
      message:
        r.unknown.length > 0
          ? `${r.saved} Angebote zugeordnet, ${r.unknown.length} ohne bekannten Plan (${r.unknown.slice(0, 5).join(", ")}).`
          : `${r.saved} Angebote zugeordnet.`,
    };
  }
  return { ok: false, message: "Unbekannte Zuordnung." };
}

/** Probelauf (mode=check) oder Import (mode=import) einer Exportdatei */
export async function migrationFileAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const get = field(formData);
  const parsed = uploadSchema.safeParse({ cohort: get("cohort"), paypalRoute: get("paypalRoute") });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[String(i.path[0])] = i.message;
    return { ok: false, message: "Bitte die markierten Felder prüfen.", fieldErrors };
  }
  const file = await fileText(formData);
  if (!file.ok) return file;
  const doImport = get("mode") === "import";
  return withShop(db(), ctx.shopId, async (tx): Promise<ActionResult> => {
    const checked = await checkFile(tx, file.text, parsed.data.paypalRoute);
    if (!checked.ok) return checked;
    const report = shortReport(checked.report);
    if (!doImport)
      return {
        ok: true,
        message: `Probelauf: ${report.ok} Abos bereit, ${report.errors} Fehler, ${report.skipped} übersprungen.`,
        data: report,
      };
    if (checked.items.length === 0)
      return { ok: false, message: "Keine Abos zum Importieren – siehe Probelauf." };
    const result = await importMigration(
      tx,
      ctx.shopId,
      {
        cohort: parsed.data.cohort,
        fileName: file.fileName,
        paypalRoute: parsed.data.paypalRoute,
        items: checked.items,
        report: checked.report,
        staffId: ctx.staffId,
      },
      keyring(),
    );
    if (result.batchId) {
      await enqueueJob(tx, {
        shopId: ctx.shopId,
        type: MIGRATION_SHOPIFY_JOB,
        payload: { batchId: result.batchId },
      });
      await enqueueJob(tx, {
        shopId: ctx.shopId,
        type: MIGRATION_REFS_JOB,
        payload: { batchId: result.batchId },
      });
    }
    return {
      ok: true,
      message: `${result.created} Abos importiert${result.existing ? `, ${result.existing} waren schon da` : ""}. Sie werden jetzt in Shopify angelegt.`,
      data: report,
    };
  });
}

const batchSchema = z.object({
  batchId: z.uuid({ error: "Lauf fehlt." }),
  op: z.enum(["retry", "refs", "activate", "undo"]),
});

/** Aktionen je Lauf: erneut in Shopify, Referenzen prüfen, aktivieren, rückgängig */
export async function batchAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const get = field(formData);
  const parsed = batchSchema.safeParse({ batchId: get("batchId"), op: get("op") });
  if (!parsed.success) return { ok: false, message: "Ungültige Aktion." };
  const { batchId, op } = parsed.data;
  const enqueue = (tx: Parameters<Parameters<typeof withShop>[2]>[0], type: string) =>
    enqueueJob(tx, { shopId: ctx.shopId, type, payload: { batchId } });
  try {
    return await withShop(db(), ctx.shopId, async (tx): Promise<ActionResult> => {
      switch (op) {
        case "retry": {
          const n = await retryShopify(tx, batchId);
          await enqueue(tx, MIGRATION_SHOPIFY_JOB);
          return { ok: true, message: `${n} Abos werden erneut in Shopify angelegt.` };
        }
        case "refs": {
          const n = await resetRefChecks(tx, batchId);
          await enqueue(tx, MIGRATION_REFS_JOB);
          return { ok: true, message: `Referenzen werden geprüft (${n} erneut).` };
        }
        case "activate": {
          if (get("confirm") !== "ja")
            return {
              ok: false,
              message:
                "Bitte bestätigen, dass die Altplattform ab dem Stichtag nicht mehr abbucht.",
              fieldErrors: { confirm: "Bestätigung fehlt." },
            };
          const r = await activateBatch(tx, ctx.shopId, {
            batchId,
            from: get("from"),
            staffId: ctx.staffId,
            today: berlinDay(new Date()),
          });
          for (const contractId of r.advancedIds)
            await enqueueJob(tx, {
              shopId: ctx.shopId,
              type: PORTAL_SYNC_JOB,
              payload: { contractId, action: "next_billing" },
            });
          return {
            ok: true,
            message: `${r.activated} Abos aktiviert${r.advanced ? `, ${r.advanced} Termine hinter den Stichtag gerückt` : ""}.`,
          };
        }
        case "undo": {
          if (get("confirm") !== "ja")
            return { ok: false, message: "Bitte Rückgängig bestätigen." };
          const n = await startUndo(tx, batchId);
          await enqueue(tx, MIGRATION_UNDO_JOB);
          return { ok: true, message: `${n} Abos werden zurückgenommen.` };
        }
      }
    });
  } catch (error) {
    if (error instanceof MigrationError) return { ok: false, message: error.message };
    throw error;
  }
}
