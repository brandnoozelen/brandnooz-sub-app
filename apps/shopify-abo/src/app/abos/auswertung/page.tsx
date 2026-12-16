import { COHORT_STEPS, RETENTION_OFFER_TYPES, formatPrice } from "@bnz-abo/core";
import { adminMetrics, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { monthLabel, percent } from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "../../session-bounce";

/**
 * Auswertung (A7): MRR, Prognose, Zu- und Abgänge je Monat mit Abwanderung, Bindung je Startmonat,
 * Kündigungsgründe und Rückhalteangebote. Regeln in abo-core subscription-metrics.ts.
 */
export default async function MetricsPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const m = await withShop(db(), ctx.shopId, (tx) => adminMetrics(tx, ctx.shopId));
  const accepted = Object.values(m.offers.accepted).reduce((s, n) => s + n, 0);
  const tiles: [string, string][] = [
    ["Laufende Abos", String(m.running)],
    ["Davon pausiert", String(m.paused)],
    ["MRR (ohne Versand)", formatPrice(m.mrr)],
    ["Abbuchungen App, 30 Tage", formatPrice(m.forecast30)],
    ["Abbuchungen App, 90 Tage", formatPrice(m.forecast90)],
  ];

  return (
    <s-page heading="Auswertung">
      <s-section>
        <s-grid gridTemplateColumns="repeat(5, 1fr)" gap="base">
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

      <s-section heading="Zu- und Abgänge der letzten 12 Monate">
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Monat</s-table-header>
            <s-table-header format="numeric">Laufend am Anfang</s-table-header>
            <s-table-header format="numeric">Neu</s-table-header>
            <s-table-header format="numeric">Abgänge</s-table-header>
            <s-table-header format="numeric">Abwanderung</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {[...m.months].reverse().map((r) => (
              <s-table-row key={r.month}>
                <s-table-cell>{monthLabel(r.month)}</s-table-cell>
                <s-table-cell>{r.runningAtStart}</s-table-cell>
                <s-table-cell>{r.started}</s-table-cell>
                <s-table-cell>{r.stopped}</s-table-cell>
                <s-table-cell>{percent(r.churnRate)}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        <s-paragraph>
          Abgang = gekündigt (Monat der Kündigung), ausgelaufen oder Zahlung gescheitert.
          Abwanderung = Abgänge unter den Abos vom Monatsanfang.
        </s-paragraph>
      </s-section>

      <s-section heading="Bindung nach Startmonat">
        {m.cohorts.length === 0 ? (
          <s-paragraph>Noch keine Abos.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Start</s-table-header>
              <s-table-header format="numeric">Abos</s-table-header>
              {COHORT_STEPS.map((k) => (
                <s-table-header key={k} format="numeric">
                  {`nach ${k} ${k === 1 ? "Monat" : "Monaten"}`}
                </s-table-header>
              ))}
            </s-table-header-row>
            <s-table-body>
              {m.cohorts.map((c) => (
                <s-table-row key={c.month}>
                  <s-table-cell>{monthLabel(c.month)}</s-table-cell>
                  <s-table-cell>{c.size}</s-table-cell>
                  {c.retention.map((v, i) => (
                    <s-table-cell key={i}>{percent(v)}</s-table-cell>
                  ))}
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section heading="Kündigungsgründe der letzten 12 Monate">
        {m.reasons.length === 0 ? (
          <s-paragraph>Keine Kündigungen.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Grund</s-table-header>
              <s-table-header format="numeric">Kündigungen</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {m.reasons.slice(0, 20).map((r) => (
                <s-table-row key={r.reason}>
                  <s-table-cell>{r.reason}</s-table-cell>
                  <s-table-cell>{r.count}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section heading="Rückhalteangebote der letzten 12 Monate">
        <s-paragraph>
          Angenommen: {accepted}
          {accepted > 0 &&
            ` (${Object.entries(m.offers.accepted)
              .map(
                ([type, n]) =>
                  `${RETENTION_OFFER_TYPES[type as keyof typeof RETENTION_OFFER_TYPES] ?? type} ${n}`,
              )
              .join(", ")})`}
          {" · "}Trotz Angebot gekündigt: {m.offers.declined}
          {accepted + m.offers.declined > 0 &&
            ` · Quote ${percent(accepted / (accepted + m.offers.declined))}`}
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
