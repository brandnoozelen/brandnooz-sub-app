import type { ExternalProvider } from "@bnz-abo/db";
import { z } from "zod";

/*
 * Zugangsdaten je Anbieter (Einstellungsseite „Zahlungsanbieter“). Gespeichert verschlüsselt
 * (provider_accounts), nie im Code oder in Env (CLAUDE.md Regel 6). Woher die Werte kommen, steht
 * in Konzept §2 „Erlaubnisse und Zugänge“.
 */

const required = (label: string) => z.string().trim().min(1, `${label} fehlt`);

export const adyenCredentials = z.object({
  apiKey: required("API-Key"),
  merchantAccount: required("Merchant Account"),
  /** Live: Präfix der Live-URL aus dem Customer Area (Developers → API URLs) */
  livePrefix: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]*$/i, "Nur Buchstaben, Ziffern und Bindestriche")
    .default(""),
  /** HMAC-Schlüssel des Standard-Webhooks (hex) */
  hmacKey: z
    .string()
    .trim()
    .regex(/^[0-9a-f]+$/i, "HMAC-Schlüssel ist eine Hex-Zeichenkette")
    .refine((v) => v.length % 2 === 0, "HMAC-Schlüssel unvollständig"),
});

export const gocardlessCredentials = z.object({
  accessToken: required("Access Token"),
  webhookSecret: required("Webhook-Secret"),
});

export const paypalCredentials = z.object({
  clientId: required("Client-ID"),
  clientSecret: required("Secret"),
  webhookId: required("Webhook-ID"),
});

export type AdyenCredentials = z.infer<typeof adyenCredentials>;
export type GoCardlessCredentials = z.infer<typeof gocardlessCredentials>;
export type PayPalCredentials = z.infer<typeof paypalCredentials>;

export const CREDENTIALS = {
  adyen: adyenCredentials,
  gocardless: gocardlessCredentials,
  paypal_direct: paypalCredentials,
} as const satisfies Record<ExternalProvider, z.ZodType>;

/** Felder je Anbieter für das Formular; secret = wird nie wieder angezeigt */
export const FIELDS: Record<
  ExternalProvider,
  { name: string; label: string; secret: boolean; details?: string }[]
> = {
  adyen: [
    { name: "merchantAccount", label: "Merchant Account", secret: false },
    {
      name: "apiKey",
      label: "API-Key",
      secret: true,
      details: "Customer Area → Developers → API credentials, Rolle für Zahlungen",
    },
    {
      name: "hmacKey",
      label: "HMAC-Schlüssel des Webhooks",
      secret: true,
      details: "Customer Area → Developers → Webhooks → Standard-Webhook",
    },
    {
      name: "livePrefix",
      label: "Präfix der Live-URL",
      secret: false,
      details: "Nur für Live, z. B. „1797a841fbb37ca7-AdyenDemo“",
    },
  ],
  gocardless: [
    {
      name: "accessToken",
      label: "Access Token",
      secret: true,
      details: "Dashboard → Developers → Create → Access token (Lesen/Schreiben)",
    },
    {
      name: "webhookSecret",
      label: "Webhook-Secret",
      secret: true,
      details: "Dashboard → Developers → Webhook endpoint",
    },
  ],
  paypal_direct: [
    { name: "clientId", label: "Client-ID", secret: false },
    { name: "clientSecret", label: "Secret", secret: true },
    { name: "webhookId", label: "Webhook-ID", secret: false },
  ],
};

export const PROVIDER_NAMES: Record<ExternalProvider, string> = {
  adyen: "Adyen",
  gocardless: "GoCardless (SEPA-Lastschrift)",
  paypal_direct: "PayPal direkt (Rückfall)",
};

/** Name der Zahlung an der Shopify-Bestellung (orderCreateManualPayment) */
export const PAYMENT_METHOD_NAMES: Record<ExternalProvider, string> = {
  adyen: "Adyen",
  gocardless: "SEPA-Lastschrift (GoCardless)",
  paypal_direct: "PayPal",
};

/** Pfadstück der Webhook-Adresse /api/zahlung/<slug>/<shopId> */
export const WEBHOOK_SLUGS: Record<ExternalProvider, string> = {
  adyen: "adyen",
  gocardless: "gocardless",
  paypal_direct: "paypal",
};

export function providerFromSlug(slug: string): ExternalProvider | null {
  const hit = Object.entries(WEBHOOK_SLUGS).find(([, s]) => s === slug);
  return hit ? (hit[0] as ExternalProvider) : null;
}
