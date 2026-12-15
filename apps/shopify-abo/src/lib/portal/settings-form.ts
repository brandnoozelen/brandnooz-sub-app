import { CUSTOMER_ACTION_KEYS, type CustomerAction } from "@bnz-abo/core";
import { z } from "zod";

/** Kundenaktionen, die das Portal schon kann (die übrigen folgen später) */
export const PORTAL_ACTIONS = ["pause", "changeAddress"] as const satisfies CustomerAction[];

const schema = z.object({
  pauseLimitPerYear: z.coerce
    .number({ error: "Bitte eine Zahl eingeben." })
    .int("Bitte eine ganze Zahl eingeben.")
    .min(0, "Mindestens 0.")
    .max(12, "Höchstens 12."),
  pauseNote: z.string().trim().max(500, "Höchstens 500 Zeichen."),
  alertEmail: z.union([z.literal(""), z.email("Bitte eine gültige E-Mail-Adresse angeben.")]),
});

export interface PortalSettingsInput {
  pauseLimitPerYear: number;
  pauseNote: string;
  alertEmail: string | null;
  customerActions: CustomerAction[];
}

/**
 * Einstellungen aus dem Formular. Aktionen, die das Portal noch nicht kann, bleiben wie gespeichert
 * (`current`), damit sie beim Speichern nicht verloren gehen.
 */
export function parsePortalSettings(
  get: (name: string) => string,
  checked: string[],
  current: CustomerAction[],
): { ok: true; data: PortalSettingsInput } | { ok: false; fieldErrors: Record<string, string> } {
  const r = schema.safeParse({
    pauseLimitPerYear: get("pauseLimitPerYear").trim() || "x",
    pauseNote: get("pauseNote"),
    alertEmail: get("alertEmail").trim(),
  });
  if (!r.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of r.error.issues) fieldErrors[String(i.path[0])] ??= i.message;
    return { ok: false, fieldErrors };
  }
  const portal = new Set<string>(PORTAL_ACTIONS);
  const customerActions = CUSTOMER_ACTION_KEYS.filter((a) =>
    portal.has(a) ? checked.includes(a) : current.includes(a),
  );
  return {
    ok: true,
    data: {
      pauseLimitPerYear: r.data.pauseLimitPerYear,
      pauseNote: r.data.pauseNote,
      alertEmail: r.data.alertEmail || null,
      customerActions,
    },
  };
}
