import { NextResponse, type NextRequest } from "next/server";

/*
 * Eingebettete App: Nur der Shopify-Admin und der eigene Shop dürfen die Seiten einbetten.
 * Mit gültigem ?shop= genau dieser Shop, sonst alle myshopify-Shops (Shopify-Vorgabe).
 */
const SHOP = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export function proxy(request: NextRequest) {
  const shop = request.nextUrl.searchParams.get("shop");
  const ancestors = shop && SHOP.test(shop) ? `https://${shop}` : "https://*.myshopify.com";
  const response = NextResponse.next();
  response.headers.set(
    "Content-Security-Policy",
    `frame-ancestors ${ancestors} https://admin.shopify.com;`,
  );
  return response;
}

export const config = { matcher: ["/((?!api/|proxy/|proxy$|_next/|favicon.ico).*)"] };
