"use server";

import { checkMailTemplate, isMailTemplateKey, MAIL_TEMPLATE_LIMITS } from "@bnz-abo/core";
import { retryMail, saveMailTemplateText, withShop } from "@bnz-abo/db";
import { z } from "zod";
import { authAction, field, type ActionResult } from "@/lib/action-auth";
import { db } from "@/lib/db";

/** Eigene Texte einer Abo-Mail speichern; alle Felder leer = Standard */
export async function saveMailTemplateAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const get = field(formData);
  const key = get("key");
  if (!isMailTemplateKey(key)) return { ok: false, message: "Unbekannte Vorlage." };
  const text = {
    subject: get("subject")
      .trim()
      .slice(0, MAIL_TEMPLATE_LIMITS.subject + 1),
    heading: get("heading")
      .trim()
      .slice(0, MAIL_TEMPLATE_LIMITS.heading + 1),
    intro: get("intro")
      .trim()
      .slice(0, MAIL_TEMPLATE_LIMITS.text + 1),
    outro: get("outro")
      .trim()
      .slice(0, MAIL_TEMPLATE_LIMITS.text + 1),
  };
  const problem = checkMailTemplate(text);
  if (problem) return { ok: false, message: problem };
  await withShop(db(), ctx.shopId, (tx) => saveMailTemplateText(tx, ctx.shopId, key, text));
  return { ok: true, message: "Vorlage gespeichert." };
}

/** Endgültig fehlgeschlagene Mail erneut in den Versand geben */
export async function retryMailAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const id = z.uuid().safeParse(field(formData)("id"));
  if (!id.success) return { ok: false, message: "Unbekannte Mail." };
  const done = await withShop(db(), ctx.shopId, (tx) => retryMail(tx, id.data));
  return done
    ? { ok: true, message: "Mail wird erneut verschickt." }
    : { ok: false, message: "Die Mail ist nicht (mehr) fehlgeschlagen." };
}
