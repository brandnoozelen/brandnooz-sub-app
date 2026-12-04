import { authenticateAdmin } from "@/lib/shopify/auth";
import { SessionBounce } from "./session-bounce";

interface Props {
  searchParams: Promise<Record<string, string | undefined>>;
}

/** Startseite im Shopify-Admin. A1: zeigt, dass Installation und Admin-API funktionieren. */
export default async function Home({ searchParams }: Props) {
  const { id_token: idToken, embedded } = await searchParams;
  if (!idToken) {
    if (embedded === "1") return <SessionBounce />;
    return (
      <main style={{ fontFamily: "system-ui", padding: 32 }}>
        <h1>brandnooz Abo</h1>
        <p>Diese App wird im Shopify-Admin geöffnet.</p>
      </main>
    );
  }

  const ctx = await authenticateAdmin(idToken);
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
      <s-section heading="Nächste Schritte">
        <s-paragraph>Abo-Pläne, Verträge und Abrechnung folgen in den Sprints A2–A5.</s-paragraph>
      </s-section>
    </s-page>
  );
}
