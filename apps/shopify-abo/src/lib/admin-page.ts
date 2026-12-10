import { authenticateAdmin, type AdminContext } from "./shopify/auth";
import { SessionTokenError } from "./shopify/session-token";

export type AdminSearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Admin-Seite aufrufen: Shopify hängt beim Öffnen `id_token` an. Fehlt es (Link innerhalb der App,
 * Neuladen) oder ist es abgelaufen (gilt 1 Minute), liefert die Funktion null – die Seite zeigt dann
 * `SessionBounce`, das sich ein frisches Token bei App Bridge holt und neu lädt.
 */
export async function adminFromSearchParams(
  searchParams: AdminSearchParams,
): Promise<AdminContext | null> {
  const token = (await searchParams).id_token;
  if (typeof token !== "string" || token === "") return null;
  try {
    return await authenticateAdmin(token);
  } catch (error) {
    if (error instanceof SessionTokenError && error.message === "Abgelaufen") return null;
    throw error;
  }
}
