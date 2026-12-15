import type { ReactNode } from "react";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const metadata = { title: "brandnooz Abo" };

/*
 * App Bridge muss als erstes, synchrones Skript geladen werden (Shopify-Vorgabe); danach die
 * Polaris-Webkomponenten. Beide kommen von Shopifys CDN und bleiben dadurch aktuell.
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="de">
      <head>
        <meta name="shopify-api-key" content={env().SHOPIFY_API_KEY} />
        <script src="https://cdn.shopify.com/shopifycloud/app-bridge.js" />
        <script src="https://cdn.shopify.com/shopifycloud/polaris.js" />
      </head>
      <body>
        <ui-nav-menu>
          <a href="/" rel="home">
            Übersicht
          </a>
          <a href="/abos">Abos</a>
          <a href="/abos/kalender">Kalender</a>
          <a href="/abos/auswertung">Auswertung</a>
          <a href="/mails">Mails</a>
          <a href="/bestell-tags">Bestell-Tags</a>
          <a href="/cool">Cool</a>
          <a href="/umzug">Umzug</a>
          <a href="/abgleich">Abgleich</a>
          <a href="/plaene">Abo-Pläne</a>
          <a href="/ausgaben">Ausgaben</a>
          <a href="/zahlungsanbieter">Zahlungsanbieter</a>
          <a href="/kundenportal">Kundenportal</a>
        </ui-nav-menu>
        {children}
      </body>
    </html>
  );
}
