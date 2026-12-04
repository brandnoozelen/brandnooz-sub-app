/*
 * Token Exchange: Session-Token (id_token) gegen ein Offline-Token tauschen, mit dem App und
 * Worker die Admin-API ohne angemeldeten Benutzer aufrufen (Planer, Abbuchungen, Webhooks).
 * Ersetzt den alten OAuth-Redirect; Installation läuft über die von Shopify verwaltete Installation
 * (shopify.app.toml: use_legacy_install_flow = false).
 *
 * Offen (Sprint A0): ob für diese App ablaufende Offline-Tokens (mit Refresh) Pflicht sind. Die
 * Antwort wird so gelesen, dass expires_in/refresh_token erkannt und gemeldet werden.
 */

export interface OfflineToken {
  accessToken: string;
  scope: string;
  expiresIn: number | null;
  refreshToken: string | null;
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
    }),
  });
  if (!res.ok) {
    throw new TokenExchangeError(`Token Exchange fehlgeschlagen (${res.status})`, res.status);
  }
  const json = (await res.json()) as {
    access_token?: string;
    scope?: string;
    expires_in?: number;
    refresh_token?: string;
  };
  if (!json.access_token) throw new TokenExchangeError("Antwort ohne access_token", 502);
  return {
    accessToken: json.access_token,
    scope: json.scope ?? "",
    expiresIn: json.expires_in ?? null,
    refreshToken: json.refresh_token ?? null,
  };
}
