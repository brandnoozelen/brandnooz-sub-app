import { coolReady, formatPrice } from "@bnz-abo/core";
import {
  VOUCHER_STATUSES,
  listCoolPackages,
  listVouchers,
  orderModuleSettings,
  voucherCounts,
  withShop,
} from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { dateOnly, dateTime, type Tone } from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "../session-bounce";
import { CoolPackagesForm, CoolSettingsForm, RetryVouchersButton } from "./forms";

const VOUCHER_LABEL: Record<string, [string, Tone]> = {
  pending: ["Wartet", "info"],
  created: ["Angelegt", "success"],
  failed: ["Fehler", "critical"],
};

/**
 * Cool-Pakete (A8): Wer ein Cool-Paket kauft, bekommt je Box einen Gutschein – ein Rabattcode in
 * Shopify, nur für ihn, einmal einlösbar, nur auf die Kollektion der Cool Boxen.
 */
export default async function CoolPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const params = await searchParams;
  const status = VOUCHER_STATUSES.find((s) => s === params.status);
  const q = typeof params.q === "string" ? params.q : "";
  const data = await withShop(db(), ctx.shopId, async (tx) => ({
    settings: await orderModuleSettings(tx, ctx.shopId),
    packages: await listCoolPackages(tx),
    vouchers: await listVouchers(tx, { q, status }),
    counts: await voucherCounts(tx),
  }));
  const { cool } = data.settings;
  const collectionTitle = cool.collectionGid
    ? await ctx.admin
        .graphql<{ collection: { title: string } | null }>(
          `query AboCoolCollection($id: ID!) { collection(id: $id) { title } }`,
          { id: cool.collectionGid },
        )
        .then((r) => r.collection?.title ?? null)
        .catch(() => null)
    : null;
  const notReady = coolReady(cool);

  return (
    <s-page heading="Cool">
      {notReady ? (
        <s-banner tone="warning">
          {notReady} Bis dahin werden Gutscheine vorgemerkt und später angelegt.
        </s-banner>
      ) : null}
      <s-section heading="Einstellungen">
        <CoolSettingsForm view={cool} collectionTitle={collectionTitle} />
      </s-section>
      <s-section heading="Cool-Pakete">
        <s-paragraph>
          Varianten, die Gutscheine bringen, und wie viele je Stück (z. B. 6er-Paket = 6).
          Gutscheine entstehen, sobald die Bestellung bezahlt ist.
        </s-paragraph>
        <CoolPackagesForm
          view={data.packages.map((p) => ({
            variantGid: p.variantGid,
            title: p.title,
            vouchers: p.vouchers,
          }))}
        />
      </s-section>
      <s-section heading="Gutscheine">
        <s-stack gap="small-200">
          <s-stack direction="inline" gap="small-200">
            <s-button href="/cool" variant="tertiary">
              Alle
            </s-button>
            {VOUCHER_STATUSES.map((s) => (
              <s-button key={s} href={`/cool?status=${s}`} variant="tertiary">
                {`${VOUCHER_LABEL[s]?.[0] ?? s} (${data.counts[s] ?? 0})`}
              </s-button>
            ))}
          </s-stack>
          <form method="get" action="/cool">
            <s-stack direction="inline" gap="small-200" alignItems="end">
              <s-search-field
                label="Suche"
                name="q"
                value={q}
                placeholder="Code, E-Mail oder Bestellung"
              />
              <s-button type="submit">Suchen</s-button>
            </s-stack>
          </form>
          {(data.counts.pending ?? 0) + (data.counts.failed ?? 0) > 0 ? (
            <RetryVouchersButton />
          ) : null}
          {data.vouchers.length === 0 ? (
            <s-paragraph>Keine Gutscheine.</s-paragraph>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">Code</s-table-header>
                <s-table-header>Bestellung</s-table-header>
                <s-table-header>Kunde</s-table-header>
                <s-table-header>Wert</s-table-header>
                <s-table-header>Gültig bis</s-table-header>
                <s-table-header>Status</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {data.vouchers.map((v) => {
                  const [label, tone] = VOUCHER_LABEL[v.status] ?? [v.status, "neutral"];
                  return (
                    <s-table-row key={v.id}>
                      <s-table-cell>{v.code}</s-table-cell>
                      <s-table-cell>{v.orderName}</s-table-cell>
                      <s-table-cell>{v.email}</s-table-cell>
                      <s-table-cell>{v.amount === null ? "–" : formatPrice(v.amount)}</s-table-cell>
                      <s-table-cell>{dateOnly(v.expiresAt)}</s-table-cell>
                      <s-table-cell>
                        <s-badge tone={tone}>{label}</s-badge>
                        {v.createdInShopifyAt ? ` ${dateTime(v.createdInShopifyAt)}` : ""}
                        {v.error ? ` ${v.error}` : ""}
                      </s-table-cell>
                    </s-table-row>
                  );
                })}
              </s-table-body>
            </s-table>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}
