import { authenticateAdmin, type AdminContext } from "./shopify/auth";
import { SessionTokenError } from "./shopify/session-token";

/** Ergebnis einer Server-Aktion im Admin (Meldung als Toast, Feldfehler am Formular) */
export type ActionResult =
  | { ok: true; id?: string; message: string; data?: unknown }
  | { ok: false; message: string; fieldErrors?: Record<string, string> };

/**
 * Server-Aktionen haben kein id_token in der URL: Der Client holt vor dem Absenden ein frisches
 * Session-Token bei App Bridge und schickt es als Feld „idToken“ mit (app/submit.ts).
 */
export async function authAction(formData: FormData): Promise<AdminContext | ActionResult> {
  const token = formData.get("idToken");
  try {
    return await authenticateAdmin(typeof token === "string" ? token : "");
  } catch (error) {
    if (error instanceof SessionTokenError)
      return { ok: false, message: "Sitzung abgelaufen. Bitte die Seite neu laden." };
    throw error;
  }
}

/** Textfeld aus dem Formular ("" wenn leer) */
export const field = (formData: FormData) => (name: string) => {
  const v = formData.get(name);
  return typeof v === "string" ? v : "";
};
