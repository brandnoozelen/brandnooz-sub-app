import type { ActionResult } from "@/lib/action-auth";

/**
 * Server-Aktion mit frischem Session-Token aufrufen und das Ergebnis als Toast zeigen.
 * Läuft nur im Browser (App Bridge).
 */
export async function submitWithToken(
  action: (formData: FormData) => Promise<ActionResult>,
  formData: FormData,
): Promise<ActionResult> {
  const token = await window.shopify?.idToken().catch(() => null);
  if (!token) {
    const result: ActionResult = { ok: false, message: "Nur im Shopify-Admin möglich." };
    window.shopify?.toast.show(result.message, { isError: true });
    return result;
  }
  formData.set("idToken", token);
  let result: ActionResult;
  try {
    result = await action(formData);
  } catch {
    result = { ok: false, message: "Speichern fehlgeschlagen. Bitte erneut versuchen." };
  }
  window.shopify?.toast.show(result.message, { isError: !result.ok });
  return result;
}
