import {
  checkCoolSettings,
  checkOrderTagSettings,
  type CoolSettings,
  type OrderTagSettings,
} from "@bnz-abo/core";
import { z } from "zod";
import { parseAmount } from "../admin/filters";

/* Formulare der Brandnooz-Module (A8): Bestell-Tags und Cool, mit deutschen Meldungen je Feld. */

type Parsed<T> = { ok: true; data: T } | { ok: false; fieldErrors: Record<string, string> };
type Get = (name: string) => string;

export function parseOrderTagSettings(
  get: Get,
  on: (name: string) => boolean = (name) => get(name) !== "",
): Parsed<OrderTagSettings> {
  const data: OrderTagSettings = {
    enabled: on("enabled"),
    newCustomer: get("newCustomer").trim(),
    prime: get("prime").trim(),
    alcohol: get("alcohol").trim(),
    subscriber: get("subscriber").trim(),
    gift: get("gift").trim(),
    primeSource: {
      customerTag: get("primeSource.customerTag").trim(),
      metafield: get("primeSource.metafield").trim(),
    },
    alcoholSource: {
      customerTag: get("alcoholSource.customerTag").trim(),
      metafield: get("alcoholSource.metafield").trim(),
    },
  };
  const fieldErrors = checkOrderTagSettings(data);
  return Object.keys(fieldErrors).length ? { ok: false, fieldErrors } : { ok: true, data };
}

export function parseCoolSettings(get: Get, on: (name: string) => boolean): Parsed<CoolSettings> {
  const fieldErrors: Record<string, string> = {};
  const valueText = get("voucherValue").trim();
  const voucherValue = valueText === "" ? null : parseAmount(valueText);
  if (valueText !== "" && voucherValue === null) fieldErrors.voucherValue = "Betrag wie 24,99.";
  const data: CoolSettings = {
    collectionGid: get("collectionGid").trim() || null,
    voucherValue,
    validityYears: Number(get("validityYears")),
    prefix: get("prefix").trim().toUpperCase(),
    combinesWithProduct: on("combinesWithProduct"),
    combinesWithOrder: on("combinesWithOrder"),
    combinesWithShipping: on("combinesWithShipping"),
  };
  const errors = { ...checkCoolSettings(data), ...fieldErrors };
  return Object.keys(errors).length ? { ok: false, fieldErrors: errors } : { ok: true, data };
}

const packages = z
  .array(
    z.object({
      variantGid: z.string().regex(/^gid:\/\/shopify\/ProductVariant\/\d+$/, "Ungültige Variante."),
      title: z.string().trim().min(1, "Titel fehlt.").max(200),
      vouchers: z.coerce
        .number()
        .int("Ganze Zahl.")
        .min(1, "Mindestens 1 Gutschein.")
        .max(12, "Höchstens 12 Gutscheine."),
    }),
  )
  .max(50, "Höchstens 50 Cool-Pakete.")
  .refine((list) => new Set(list.map((p) => p.variantGid)).size === list.length, {
    message: "Jede Variante nur einmal.",
  });

export type CoolPackageInput = z.infer<typeof packages>[number];

/** Pakete als JSON aus dem Formular (Feld „packages“) */
export function parseCoolPackages(json: string): Parsed<CoolPackageInput[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(json || "[]");
  } catch {
    return { ok: false, fieldErrors: { packages: "Ungültige Eingabe." } };
  }
  const r = packages.safeParse(raw);
  if (!r.success)
    return { ok: false, fieldErrors: { packages: r.error.issues[0]?.message ?? "Ungültig." } };
  return { ok: true, data: r.data };
}
