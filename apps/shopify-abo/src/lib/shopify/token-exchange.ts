/*
 * Token Exchange: Session-Token (id_token) gegen ein Offline-Token tauschen, mit dem App und
 * Worker die Admin-API ohne angemeldeten Benutzer aufrufen (Planer, Abbuchungen, Webhooks).
 * Ersetzt den alten OAuth-Redirect; Installation läuft über die von Shopify verwaltete Installation
 * (shopify.app.toml: use_legacy_install_flow = false).
 *
 * Abo-App (16.12.2026): Shopify nimmt unbefristete Offline-Tokens nicht mehr an („Non-expiring
 * access tokens are no longer accepted“). Angefordert wird deshalb ein ablaufendes Token
 * (`expiring: 1`) mit Refresh-Token; refreshOfflineToken() erneuert es.
 */

export interface OfflineToken {
  accessToken: string;
  scope: string;
  /** Sekunden bis zum Ablauf des Access-Tokens */
  expiresIn: number | null;
  refreshToken: string | null;
  /** Sekunden bis zum Ablauf des Refresh-Tokens */
  refreshTokenExpiresIn: number | null;
}

export class TokenExchangeError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function exchangeForOfflineToken(input: {
  shop: string;
  sessionToken: string;
  apiKey: string;
  apiSecret: string;
  fetchImpl?: typeof fetch;
}): Promise<OfflineToken> {
  const res = await (input.fetchImpl ?? fetch)(`https://${input.shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: input.apiKey,
      client_secret: input.apiSecret,
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: input.sessionToken,
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
      requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
      expiring: "1",
    }),
  });
  return readToken(res, "Token Exchange");
}

/** Ablaufendes Offline-Token mit dem Refresh-Token erneuern (das Refresh-Token wechselt dabei) */
export async function refreshOfflineToken(input: {
  shop: string;
  refreshToken: string;
  apiKey: string;
  apiSecret: string;
  fetchImpl?: typeof fetch;
}): Promise<OfflineToken> {
  const res = await (input.fetchImpl ?? fetch)(`https://${input.shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: input.apiKey,
      client_secret: input.apiSecret,
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
    }),
  });
  return readToken(res, "Token-Erneuerung");
}

async function readToken(res: Response, what: string): Promise<OfflineToken> {
  if (!res.ok) throw new TokenExchangeError(`${what} fehlgeschlagen (${res.status})`, res.status);
  const json = (await res.json()) as {
    access_token?: string;
    scope?: string;
    expires_in?: number;
    refresh_token?: string;
    refresh_token_expires_in?: number;
  };
  if (!json.access_token) throw new TokenExchangeError("Antwort ohne access_token", 502);
  return {
    accessToken: json.access_token,
    scope: json.scope ?? "",
    expiresIn: json.expires_in ?? null,
    refreshToken: json.refresh_token ?? null,
    refreshTokenExpiresIn: json.refresh_token_expires_in ?? null,
  };
}
