import { describe, expect, it, vi } from "vitest";
import { exchangeForOfflineToken, refreshOfflineToken, TokenExchangeError } from "./token-exchange";

const base = { shop: "dev-abo.myshopify.com", sessionToken: "jwt", apiKey: "k", apiSecret: "s" };

describe("exchangeForOfflineToken", () => {
  it("schickt den Token-Exchange-Antrag und liest das Offline-Token", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ access_token: "shpat_x", scope: "read_products,write_products" }),
    );
    const t = await exchangeForOfflineToken({ ...base, fetchImpl });
    expect(t).toEqual({
      accessToken: "shpat_x",
      scope: "read_products,write_products",
      expiresIn: null,
      refreshToken: null,
      refreshTokenExpiresIn: null,
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://dev-abo.myshopify.com/admin/oauth/access_token");
    expect(JSON.parse(init.body as string)).toMatchObject({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: "jwt",
      requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
      expiring: "1",
    });
  });

  it("erneuert mit dem Refresh-Token und liest die Ablaufzeiten", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        access_token: "shpat_neu",
        scope: "read_products",
        expires_in: 3600,
        refresh_token: "shprt_neu",
        refresh_token_expires_in: 7776000,
      }),
    );
    const t = await refreshOfflineToken({
      shop: base.shop,
      refreshToken: "shprt_alt",
      apiKey: "k",
      apiSecret: "s",
      fetchImpl,
    });
    expect(t).toEqual({
      accessToken: "shpat_neu",
      scope: "read_products",
      expiresIn: 3600,
      refreshToken: "shprt_neu",
      refreshTokenExpiresIn: 7776000,
    });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      client_id: "k",
      client_secret: "s",
      grant_type: "refresh_token",
      refresh_token: "shprt_alt",
    });
  });

  it("meldet Fehler mit Status", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 400 }));
    await expect(exchangeForOfflineToken({ ...base, fetchImpl })).rejects.toBeInstanceOf(
      TokenExchangeError,
    );
  });
});
