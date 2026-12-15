import { formatPrice } from "@bnz-abo/core";
import { contractCounts, forecastMonths, outboxCounts, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { monthLabel } from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "./session-bounce";

/** Startseite im Shopify-Admin: was heute zu tun ist, Kennzahlen, Verbindung. */
export default async function Home({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;

  const [data, overview] = await Promise.all([
    ctx.admin.graphql<{ shop: { name: string; currencyCode: string } }>(
      `{ shop { name currencyCode } }`,
    ),
    withShop(db(), ctx.shopId, async (tx) => ({
      counts: await contractCounts(tx),
      months: await forecastMonths(tx, 2),
      mails: await outboxCounts(tx),
    })),
  ]);
  const { counts, months, mails } = overview;
  const todo: [string, number, string][] = [
    ["Kündigungen prüfen", counts.review, "/abos/kuendigungen"],
    ["Zahlungsprobleme", counts.problem, "/abos?probleme=1"],
  ];
  const tiles: [string, string][] = [
    ["Aktiv", String(counts.byStatus.active)],
    ["Pausiert", String(counts.byStatus.paused)],
    ["Gekündigt, laufen noch", String(counts.byStatus.cancelled)],
    ["Noch bei der Altplattform", String(counts.legacy)],
  ];

  return (
    <s-page heading="brandnooz Abo">
      <s-section heading="Zu tun">
        <s-stack direction="inline" gap="base">
          {todo.map(([label, n, href]) => (
            <s-button key={href} href={href} variant={n > 0 ? "primary" : "secondary"}>
              {`${label}: ${n}`}
            </s-button>
          ))}
        </s-stack>
      </s-section>
      <s-section heading="Abos">
        <s-grid gridTemplateColumns="repeat(4, 1fr)" gap="base">
          {tiles.map(([label, value]) => (
            <s-box key={label} padding="base" border="base" borderRadius="base">
              <s-stack gap="small-200">
                <s-text color="subdued">{label}</s-text>
                <s-heading>{value}</s-heading>
              </s-stack>
            </s-box>
          ))}
        </s-grid>
      </s-section>
      <s-section heading="Abbuchungen durch die App">
        <s-stack gap="small-200">
          {months.map((m) => (
            <s-paragraph key={m.month}>
              {monthLabel(m.month)}: {m.app.count} Abbuchungen, {formatPrice(m.app.sum)}
              {m.legacy.count > 0 && ` · noch ${m.legacy.count} über die Altplattform`}
            </s-paragraph>
          ))}
          <s-stack direction="inline" gap="small-200">
            <s-button href="/abos/kalender">Kalender und Prognose</s-button>
            <s-button href="/abos/auswertung">Auswertung</s-button>
          </s-stack>
        </s-stack>
      </s-section>
      <s-section heading="Verbindung">
        <s-paragraph>
          Verbunden mit <s-text type="strong">{data.shop.name}</s-text> ({ctx.shop},{" "}
          {data.shop.currencyCode}). Mails im Ausgang, noch nicht verschickt: {mails.pending ?? 0}.
        </s-paragraph>
        <s-badge tone="success">App installiert</s-badge>
      </s-section>
    </s-page>
  );
}
