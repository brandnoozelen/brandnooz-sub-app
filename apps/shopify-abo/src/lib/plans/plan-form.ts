/*
 * Quelle: wawisys apps/admin/src/app/(app)/einstellungen/abos/schema.ts (Stand 03.12.2026).
 * Abo-App: ohne Mehrartikel-Rabatt, Mitgliedschaft, Einrichtungsgebühr, Mindestwarenwert und
 * Versandregel (macht Shopify); neu: Geschenk-Abo und Pausen-Limit je Jahr; Gratis-Artikel als
 * Shopify-Variante (GID). Die fachlichen Grenzen prüft `planIssues` aus @bnz-abo/core.
 */
import {
  INTERVAL_UNITS,
  parsePrice,
  planIssues,
  type Discount,
  type DiscountStep,
  type FixedSchedule,
  type PlanGift,
  type PlanPrepaid,
  type PlanTerms,
  type PlanTrial,
} from "@bnz-abo/core";
import type { PlanInput } from "@bnz-abo/db";
import { z } from "zod";

export const DISCOUNT_TYPES = {
  none: "Kein Rabatt",
  percent: "Prozent",
  amount: "Betrag je Stück",
  fixed: "Festpreis je Stück",
} as const;
type DiscountType = keyof typeof DISCOUNT_TYPES;

/** So viele Staffelzeilen zeigt das Formular. */
export const STEP_ROWS = 3;

export type PlanFormResult =
  { ok: true; data: PlanInput } | { ok: false; fieldErrors: Record<string, string> };

const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/\d+$/;

const optionalCount = (max: number) =>
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      if (v === "") return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > max) {
        ctx.addIssue({ code: "custom", message: `Ganze Zahl bis ${max} oder leer lassen.` });
        return null;
      }
      return n;
    });

const formSchema = z.object({
  name: z.string().trim().min(2, "Bitte einen Namen angeben.").max(60, "Höchstens 60 Zeichen."),
  intervalCount: z.coerce
    .number({ message: "Bitte eine Zahl angeben." })
    .int("Bitte eine ganze Zahl angeben."),
  intervalUnit: z.enum(INTERVAL_UNITS, { message: "Bitte eine Einheit wählen." }),
  minDeliveries: optionalCount(999),
  maxDeliveries: optionalCount(999),
  pauseLimitPerYear: optionalCount(12),
});

function discountFrom(
  type: string,
  value: string,
  field: string,
  errors: Record<string, string>,
): Discount | null {
  if (!Object.hasOwn(DISCOUNT_TYPES, type)) {
    errors[field] = "Bitte eine Rabattart wählen.";
    return null;
  }
  const kind = type as DiscountType;
  if (kind === "none") return { type: "none" };
  if (kind === "percent") {
    const n = Number(value.trim().replace(",", "."));
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      errors[field] = "Prozent als ganze Zahl von 1 bis 100.";
      return null;
    }
    return { type: "percent", value: n };
  }
  const cents = parsePrice(value);
  if (cents === null) {
    errors[field] = "Betrag wie 2,50 eingeben.";
    return null;
  }
  return { type: kind, value: cents };
}

/** Liest das Formular; `get` liefert den Text eines Feldes ("" wenn leer). */
export function parsePlanForm(
  get: (name: string) => string,
  flags: { active: boolean; isGift: boolean },
): PlanFormResult {
  const fieldErrors: Record<string, string> = {};
  const parsed = formSchema.safeParse({
    name: get("name"),
    intervalCount: get("intervalCount"),
    intervalUnit: get("intervalUnit"),
    minDeliveries: get("minDeliveries"),
    maxDeliveries: get("maxDeliveries"),
    pauseLimitPerYear: get("pauseLimitPerYear"),
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0])] ??= issue.message;
  }
  const discount = discountFrom(get("discountType"), get("discountValue"), "discount", fieldErrors);
  const discountSteps: DiscountStep[] = [];
  for (let i = 0; i < STEP_ROWS; i++) {
    const from = get(`stepFrom${i}`).trim();
    if (from === "") continue;
    const n = Number(from);
    if (!Number.isInteger(n)) {
      fieldErrors.discountSteps ??= "Lieferung als ganze Zahl angeben, z. B. 4.";
      continue;
    }
    const stepDiscount = discountFrom(
      get(`stepType${i}`),
      get(`stepValue${i}`),
      "discountSteps",
      fieldErrors,
    );
    if (stepDiscount) discountSteps.push({ from: n, discount: stepDiscount });
  }
  // Gratis-Artikel (z. B. Gratisbox zur ersten Bestellung): ohne Variante keiner
  let gift: PlanGift | null = null;
  const giftVariant = get("giftVariantId").trim();
  if (giftVariant !== "") {
    if (!VARIANT_GID.test(giftVariant)) fieldErrors.gift = "Bitte eine Variante wählen.";
    else
      gift = {
        variantId: giftVariant,
        quantity: Number(get("giftQuantity").trim() || "1"),
        delivery: Number(get("giftDelivery").trim() || "1"),
        title: get("giftTitle").trim(),
      };
  }
  // Probezeit: leer = keine; Rabatt leer = gratis
  let trial: PlanTrial | null = null;
  const trialDays = get("trialDays").trim();
  if (trialDays !== "") {
    trial = { days: Number(trialDays), percent: Number(get("trialPercent").trim() || "100") };
  }
  // Feste Termine: „21“ → [21]; leer = Intervall
  let fixed: FixedSchedule | null = null;
  const fixedDays = get("fixedDays").trim();
  if (fixedDays !== "") {
    fixed = {
      days: fixedDays
        .split(/[\s,;.]+/)
        .filter(Boolean)
        .map(Number),
      cutoffDays: Number(get("fixedCutoff").trim() || "0"),
    };
  }
  // Prepaid: leer = keins. Geschenk-Abos enden nach dem Block (Konzept §5).
  let prepaid: PlanPrepaid | null = null;
  const prepaidDeliveries = get("prepaidDeliveries").trim();
  if (prepaidDeliveries !== "") {
    prepaid = {
      deliveries: Number(prepaidDeliveries),
      after: !flags.isGift && get("prepaidAfter") === "continue" ? "continue" : "end",
    };
  }
  if (!parsed.success || !discount || Object.keys(fieldErrors).length > 0)
    return { ok: false, fieldErrors };

  const terms: PlanTerms = {
    name: parsed.data.name,
    intervalUnit: parsed.data.intervalUnit,
    intervalCount: parsed.data.intervalCount,
    minDeliveries: parsed.data.minDeliveries,
    maxDeliveries: parsed.data.maxDeliveries,
    setupFee: 0,
    minOrderValue: null,
    shipping: "normal",
    discount,
    discountSteps: discountSteps.sort((a, b) => a.from - b.from),
    gift,
    trial,
    fixed,
    prepaid,
  };
  // Feste Termine liefern monatlich – das Intervall folgt daraus
  if (fixed) {
    terms.intervalUnit = "month";
    terms.intervalCount = 1;
  }
  for (const issue of planIssues(terms)) fieldErrors[issue.field] ??= issue.message;
  if (flags.isGift && !prepaid) fieldErrors.prepaidDeliveries = "Geschenk-Abos sind Prepaid.";
  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return {
    ok: true,
    data: {
      ...terms,
      active: flags.active,
      isGift: flags.isGift,
      pauseLimitPerYear: parsed.data.pauseLimitPerYear,
    },
  };
}
