import { describe, expect, it, vi } from "vitest";
import { adminClient, AdminApiError } from "./admin-api";

const opts = {
  shop: "s.myshopify.com",
  accessToken: "t",
  apiVersion: "2026-10",
  sleep: async () => {},
};

describe("adminClient", () => {
  it("liefert data und schickt das Token", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ data: { shop: { name: "Dev" } } }));
    const data = await adminClient({ ...opts, fetchImpl }).graphql<{ shop: { name: string } }>(
      "{ shop { name } }",
    );
    expect(data.shop.name).toBe("Dev");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://s.myshopify.com/admin/api/2026-10/graphql.json");
    expect((init.headers as Record<string, string>)["X-Shopify-Access-Token"]).toBe("t");
  });

  it("wiederholt bei Drosselung und 503", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] }),
      )
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: { ok: true } }));
    expect(await adminClient({ ...opts, fetchImpl }).graphql("{ ok }")).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("wirft bei GraphQL-Fehlern und 401", async () => {
    const err = vi.fn(async () =>
      Response.json({ errors: [{ message: "Field x doesn't exist" }] }),
    );
    await expect(adminClient({ ...opts, fetchImpl: err }).graphql("{ x }")).rejects.toBeInstanceOf(
      AdminApiError,
    );
    const unauthorized = vi.fn(async () => new Response("", { status: 401 }));
    await expect(
      adminClient({ ...opts, fetchImpl: unauthorized }).graphql("{ x }"),
    ).rejects.toThrow(/401/);
  });
});
