import {
  BILLING_PROVIDERS,
  CONTRACT_STATUSES,
  contractCounts,
  listContracts,
  listPlans,
  withShop,
} from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { filterQuery, parseFilter } from "@/lib/admin/filters";
import { PROVIDER_LABEL, STATUS_LABEL, dateOnly } from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "../session-bounce";
import { BulkForm, ExportButton } from "./forms";

const LIMIT = 200;

/**
 * Abo-Liste (A7): Suche, Filter, Schnellfilter für den Kundenservice (zu prüfende Kündigungen,
 * Zahlungsprobleme, fällig), Massenaktionen und CSV-Export mit denselben Filtern.
 */
export default async function ContractsPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const filter = parseFilter(await searchParams);
  const { rows, counts, plans } = await withShop(db(), ctx.shopId, async (tx) => ({
    rows: await listContracts(tx, filter, new Date(), LIMIT),
    counts: await contractCounts(tx),
    plans: await listPlans(tx),
  }));
  const query = filterQuery(filter);
  const quick: [string, string, number | null][] = [
    ["Alle", "/abos", null],
    ["Kündigungen prüfen", "/abos/kuendigungen", counts.review],
    ["Zahlungsprobleme", "/abos?probleme=1", counts.problem],
    ["Fällig in 7 Tagen", "/abos?faellig=7", null],
    ["Pausiert", "/abos?status=paused", counts.byStatus.paused],
  ];

  return (
    <s-page heading="Abos">
      <s-section>
        <s-stack direction="inline" gap="small-200">
          {quick.map(([label, href, n]) => (
            <s-button key={href} href={href} variant="tertiary">
              {n === null ? label : `${label} (${n})`}
            </s-button>
          ))}
        </s-stack>
      </s-section>
      <s-section heading="Suchen und filtern">
        <form method="get" action="/abos">
          <s-stack gap="small-200">
            <s-grid gridTemplateColumns="2fr 1fr 1fr 1fr" gap="base">
              <s-search-field
                label="Suche"
                name="q"
                value={filter.q ?? ""}
                placeholder="Abo-Nummer, E-Mail, Artikel oder SKU"
              />
              <s-select label="Status" name="status" value={filter.status ?? ""}>
                <s-option value="">Alle</s-option>
                {CONTRACT_STATUSES.map((s) => (
                  <s-option key={s} value={s}>
                    {STATUS_LABEL[s][0]}
                  </s-option>
                ))}
              </s-select>
              <s-select label="Abrechnung" name="anbieter" value={filter.provider ?? ""}>
                <s-option value="">Alle</s-option>
                {BILLING_PROVIDERS.map((p) => (
                  <s-option key={p} value={p}>
                    {PROVIDER_LABEL[p]}
                  </s-option>
                ))}
              </s-select>
              <s-select label="Plan" name="plan" value={filter.planId ?? ""}>
                <s-option value="">Alle</s-option>
                {plans.map((p) => (
                  <s-option key={p.id} value={p.id}>
                    {p.name}
                  </s-option>
                ))}
              </s-select>
            </s-grid>
            <s-stack direction="inline" gap="small-200" justifyContent="end">
              <ExportButton query={query} />
              <s-button type="submit" variant="primary">
                Anzeigen
              </s-button>
            </s-stack>
          </s-stack>
        </form>
      </s-section>
      {rows.length === 0 ? (
        <s-section>
          <s-paragraph>Keine Abos zu diesem Filter.</s-paragraph>
        </s-section>
      ) : (
        <BulkForm>
          <s-section padding="none">
            <s-table>
              <s-table-header-row>
                <s-table-header>Auswahl</s-table-header>
                <s-table-header listSlot="primary">Abo</s-table-header>
                <s-table-header>Status</s-table-header>
                <s-table-header>Kunde</s-table-header>
                <s-table-header>Plan und Artikel</s-table-header>
                <s-table-header>Abrechnung</s-table-header>
                <s-table-header>Nächste Abbuchung</s-table-header>
                <s-table-header format="numeric">Lieferungen</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {rows.map((r) => {
                  const [label, tone] = STATUS_LABEL[r.status];
                  return (
                    <s-table-row key={r.id}>
                      <s-table-cell>
                        <s-checkbox
                          name="ids"
                          value={r.id}
                          label={`Abo ${r.number} auswählen`}
                          labelAccessibilityVisibility="exclusive"
                        />
                      </s-table-cell>
                      <s-table-cell>
                        <s-link href={`/abos/${r.id}`}>Abo {r.number}</s-link>
                      </s-table-cell>
                      <s-table-cell>
                        <s-stack direction="inline" gap="small-200">
                          <s-badge tone={tone}>{label}</s-badge>
                          {r.openReview && <s-badge tone="warning">Kündigung prüfen</s-badge>}
                          {r.problem && <s-badge tone="critical">Zahlung</s-badge>}
                        </s-stack>
                      </s-table-cell>
                      <s-table-cell>{r.email}</s-table-cell>
                      <s-table-cell>
                        {r.planName}
                        {r.items ? ` · ${r.items}` : ""}
                      </s-table-cell>
                      <s-table-cell>
                        {PROVIDER_LABEL[r.provider]}
                        {r.billingFrom === null && " · Altplattform"}
                      </s-table-cell>
                      <s-table-cell>
                        {r.nextBillingAt ? dateOnly(r.nextBillingAt) : "–"}
                      </s-table-cell>
                      <s-table-cell>{r.deliveries}</s-table-cell>
                    </s-table-row>
                  );
                })}
              </s-table-body>
            </s-table>
          </s-section>
          {rows.length === LIMIT && (
            <s-paragraph>
              Es werden die ersten {LIMIT} Abos gezeigt. Bitte den Filter eingrenzen – der Export
              enthält alle.
            </s-paragraph>
          )}
        </BulkForm>
      )}
    </s-page>
  );
}
