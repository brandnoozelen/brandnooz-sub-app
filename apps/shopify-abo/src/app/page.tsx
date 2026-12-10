import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { SessionBounce } from "./session-bounce";

/** Startseite im Shopify-Admin: Verbindung und Einstieg. */
export default async function Home({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;

  const data = await ctx.admin.graphql<{ shop: { name: string; currencyCode: string } }>(
    `{ shop { name currencyCode } }`,
  );

  return (
    <s-page heading="brandnooz Abo">
      <s-section heading="Verbindung">
        <s-paragraph>
          Verbunden mit <s-text type="strong">{data.shop.name}</s-text> ({ctx.shop},{" "}
          {data.shop.currencyCode}).
        </s-paragraph>
        <s-badge tone="success">App installiert</s-badge>
      </s-section>
      <s-section heading="Abo-Pläne">
        <s-paragraph>
          Pläne anlegen, Produkten zuordnen und als Kaufoption nach Shopify übertragen.
        </s-paragraph>
        <s-button href="/plaene">Zu den Plänen</s-button>
      </s-section>
    </s-page>
  );
}
