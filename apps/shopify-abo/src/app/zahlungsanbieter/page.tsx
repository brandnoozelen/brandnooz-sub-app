import { EXTERNAL_PROVIDERS, getProviderAccount, getShopSettings, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { FIELDS, PROVIDER_NAMES, WEBHOOK_SLUGS } from "@/lib/billing/providers/credentials";
import { db, keyring } from "@/lib/db";
import { env } from "@/lib/env";
import { SessionBounce } from "../session-bounce";
import { ProviderForm, SepaLeadForm, type ProviderView } from "./forms";

const dateTime = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/Berlin",
});

/**
 * Zugänge für Weg B (Adyen, GoCardless, PayPal direkt): Abos, deren Zahlungsvollmacht beim
 * Anbieter liegt, bucht die App dort selbst ab (Konzept §2). Geheimnisse werden verschlüsselt
 * gespeichert und nie wieder angezeigt.
 */
export default async function ProvidersPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;

  const { accounts, settings } = await withShop(db(), ctx.shopId, async (tx) => ({
    accounts: await Promise.all(
      EXTERNAL_PROVIDERS.map((p) => getProviderAccount(tx, ctx.shopId, p, keyring())),
    ),
    settings: await getShopSettings(tx, ctx.shopId),
  }));
  const appUrl = env().SHOPIFY_APP_URL ?? "https://abo.<domain>";

  return (
    <s-page heading="Zahlungsanbieter">
      <s-section>
        <s-paragraph>
          Neue Abos und PayPal bucht Shopify ab. Bestandsabos mit Karte bei Adyen oder SEPA-Mandat
          bei GoCardless bucht die App selbst bei diesem Anbieter ab; danach legt sie die Bestellung
          in Shopify an, trägt die Zahlung ein und setzt „payment-ok“. Mandate, Tokens und
          PayPal-Vereinbarungen werden dabei nie widerrufen.
        </s-paragraph>
      </s-section>
      {EXTERNAL_PROVIDERS.map((provider, i) => {
        const account = accounts[i];
        const view: ProviderView = {
          provider,
          saved: Boolean(account),
          sandbox: account?.sandbox ?? true,
          values: Object.fromEntries(
            FIELDS[provider]
              .filter((f) => !f.secret)
              .map((f) => [f.name, account?.credentials[f.name] ?? ""]),
          ),
        };
        return (
          <s-section key={provider} heading={PROVIDER_NAMES[provider]}>
            <s-stack gap="base">
              <s-stack direction="inline" gap="small-200">
                {account ? (
                  <s-badge tone={account.sandbox ? "info" : "success"}>
                    {account.sandbox ? "Sandbox" : "Live"} · gespeichert{" "}
                    {dateTime.format(account.updatedAt)}
                  </s-badge>
                ) : (
                  <s-badge tone="warning">Kein Zugang</s-badge>
                )}
              </s-stack>
              <s-text-field
                label="Webhook-Adresse beim Anbieter eintragen"
                value={`${appUrl}/api/zahlung/${WEBHOOK_SLUGS[provider]}/${ctx.shopId}`}
                readOnly
              />
              <ProviderForm view={view} />
            </s-stack>
          </s-section>
        );
      })}
      <s-section heading="SEPA-Lastschrift">
        <SepaLeadForm days={settings.sepaLeadDays} />
      </s-section>
    </s-page>
  );
}
