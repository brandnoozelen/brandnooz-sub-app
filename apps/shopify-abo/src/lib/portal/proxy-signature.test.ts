import { describe, expect, it } from "vitest";
import { proxyMessage, signProxyParams, verifyProxyRequest } from "./proxy-signature";

const SECRET = "hush";
const NOW = new Date("2027-05-02T10:00:00Z");
const ts = String(NOW.getTime() / 1000);

function signed(extra: Record<string, string> = {}) {
  const p = new URLSearchParams({
    shop: "brandnooz.myshopify.com",
    logged_in_customer_id: "",
    path_prefix: "/apps/abo",
    timestamp: ts,
    ...extra,
  });
  p.set("signature", signProxyParams(p, SECRET));
  return p;
}

describe("App-Proxy-Signatur", () => {
  it("Beispiel aus der Shopify-Doku", () => {
    const p = new URLSearchParams(
      "extra=1&extra=2&shop=shop-name.myshopify.com&logged_in_customer_id=1&path_prefix=%2Fapps%2Fawesome_reviews&timestamp=1317327555&signature=4c68c8624d737112c91818c11017d24d334b524cb5c2b8ba08daa056f7395ddb",
    );
    expect(proxyMessage(p)).toBe(
      "extra=1,2logged_in_customer_id=1path_prefix=/apps/awesome_reviewsshop=shop-name.myshopify.comtimestamp=1317327555",
    );
    expect(signProxyParams(p, "hush")).toBe(
      "4c68c8624d737112c91818c11017d24d334b524cb5c2b8ba08daa056f7395ddb",
    );
  });

  it("Beispiel ohne eingeloggten Kunden (leerer Wert bleibt „key=“)", () => {
    const p = new URLSearchParams(
      "extra=1&extra=2&shop=shop-name.myshopify.com&logged_in_customer_id=&path_prefix=%2Fapps%2Fawesome_reviews&timestamp=1317327555",
    );
    expect(signProxyParams(p, "hush")).toBe(
      "e072b6d7e6622d85912a5214b860d3100dc1e73d9bc29f43796ac8c9ff8093cb",
    );
  });

  it("gültig: Shop, Kunde, Präfix", () => {
    expect(verifyProxyRequest(signed({ logged_in_customer_id: "42" }), SECRET, NOW)).toEqual({
      shop: "brandnooz.myshopify.com",
      customerId: "42",
      pathPrefix: "/apps/abo",
    });
    expect(verifyProxyRequest(signed(), SECRET, NOW)?.customerId).toBeNull();
  });

  it("abgelehnt: geändert, falsches Geheimnis, zu alt, ohne Signatur", () => {
    const p = signed();
    p.set("logged_in_customer_id", "7");
    expect(verifyProxyRequest(p, SECRET, NOW)).toBeNull();
    expect(verifyProxyRequest(signed(), "anders", NOW)).toBeNull();
    expect(verifyProxyRequest(signed(), SECRET, new Date(NOW.getTime() + 11 * 60_000))).toBeNull();
    const none = signed();
    none.delete("signature");
    expect(verifyProxyRequest(none, SECRET, NOW)).toBeNull();
  });
});
