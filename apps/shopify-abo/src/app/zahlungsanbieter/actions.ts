"use server";

import {
  EXTERNAL_PROVIDERS,
  getProviderAccount,
  getShopSettings,
  saveProviderAccount,
  shopSettings,
  withShop,
  type ExternalProvider,
} from "@bnz-abo/db";
import { authAction, field, type ActionResult } from "@/lib/action-auth";
import { providerClient } from "@/lib/billing/providers";
import { PROVIDER_NAMES } from "@/lib/billing/providers/credentials";
import { parseProviderForm, parseSepaLeadDays } from "@/lib/billing/providers/form";
import { db, keyring } from "@/lib/db";

const INVALID = "Bitte die markierten Felder prüfen.";

const providerOf = (value: string): ExternalProvider | null =>
  (EXTERNAL_PROVIDERS as readonly string[]).includes(value) ? (value as ExternalProvider) : null;

/** Zugang speichern (verschlüsselt); leere Geheimnisse behalten den gespeicherten Wert */
export async function saveProviderAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const get = field(formData);
  const provider = providerOf(get("provider"));
  if (!provider) return { ok: false, message: "Unbekannter Zahlungsanbieter." };
  return withShop(db(), ctx.shopId, async (tx) => {
    const existing = await getProviderAccount(tx, ctx.shopId, provider, keyring());
    const parsed = parseProviderForm(provider, get, existing?.credentials ?? null);
    if (!parsed.ok) return { ok: false, message: INVALID, fieldErrors: parsed.fieldErrors };
    await saveProviderAccount(tx, ctx.shopId, { provider, ...parsed.data }, keyring());
    return { ok: true, message: `${PROVIDER_NAMES[provider]} gespeichert.` };
  });
}

/** Zugang beim Anbieter ausprobieren (ohne Zahlung) */
export async function testProviderAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const provider = providerOf(field(formData)("provider"));
  if (!provider) return { ok: false, message: "Unbekannter Zahlungsanbieter." };
  const account = await withShop(db(), ctx.shopId, (tx) =>
    getProviderAccount(tx, ctx.shopId, provider, keyring()),
  );
  if (!account) return { ok: false, message: "Noch kein Zugang gespeichert." };
  try {
    return { ok: true, message: await providerClient(account).testConnection() };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** SEPA-Vorlauf: so viele Tage vor dem Termin wird die Lastschrift angelegt */
export async function saveSepaLeadAction(formData: FormData): Promise<ActionResult> {
  const ctx = await authAction(formData);
  if ("ok" in ctx) return ctx;
  const parsed = parseSepaLeadDays(field(formData)("sepaLeadDays"));
  if (!parsed.ok) return { ok: false, message: INVALID, fieldErrors: parsed.fieldErrors };
  await withShop(db(), ctx.shopId, async (tx) => {
    await getShopSettings(tx, ctx.shopId);
    await tx.update(shopSettings).set({ sepaLeadDays: parsed.data });
  });
  return { ok: true, message: "SEPA-Vorlauf gespeichert." };
}
