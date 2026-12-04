import { describe, expect, it, vi } from "vitest";
import { exchangeForOfflineToken, TokenExchangeError } from "./token-exchange";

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
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://dev-abo.myshopify.com/admin/oauth/access_token");
    expect(JSON.parse(init.body as string)).toMatchObject({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: "jwt",
      requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
    });
  });

  it("meldet Fehler mit Status", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 400 }));
    await expect(exchangeForOfflineToken({ ...base, fetchImpl })).rejects.toBeInstanceOf(
      TokenExchangeError,
    );
  });
});
