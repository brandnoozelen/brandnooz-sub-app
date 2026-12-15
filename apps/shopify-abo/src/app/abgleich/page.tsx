import { FINDING_KINDS, berlinDay, type FindingCode } from "@bnz-abo/core";
import { getReconcileRun, listReconcileRuns, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { dateTime } from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "../session-bounce";
import { DryRunForm, RunNow } from "./forms";

/** Nächster 21. ab heute (Berliner Tag) – Vorgabe für den Trockenlauf */
function next21(today: string): string {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  if (d <= 21) return `${y}-${String(m).padStart(2, "0")}-21`;
  return m === 12 ? `${y + 1}-01-21` : `${y}-${String(m + 1).padStart(2, "0")}-21`;
}

const summaryText = (summary: Partial<Record<FindingCode, number>>) =>
  Object.entries(summary)
    .map(([code, n]) => `${FINDING_KINDS[code as FindingCode]?.label ?? code}: ${n}`)
    .join(" · ");

/**
 * Abgleich (A10): Läufe des täglichen Abgleichs (App ↔ Shopify ↔ Anbieter) mit Abweichungen,
 * Abgleich von Hand, Trockenlauf am 21. vor dem Stichtag. Der Abgleich ändert nichts.
 */
export default async function ReconcilePage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const params = await searchParams;
  const wanted =
    typeof params.lauf === "string" && /^[0-9a-f-]{36}$/.test(params.lauf) ? params.lauf : null;
  const data = await withShop(db(), ctx.shopId, async (tx) => {
    const runs = await listReconcileRuns(tx);
    const id = wanted ?? runs[0]?.id ?? null;
    return { runs, run: id ? await getReconcileRun(tx, id) : null };
  });
  const today = berlinDay(new Date());
  const run = data.run;

  return (
    <s-page heading="Abgleich">
      <s-section>
        <s-stack gap="base">
          <s-paragraph>
            Jeden Morgen ab 6 Uhr vergleicht die App ihre Abos und Abbuchungen mit Shopify
            (Verträge, Bestellungen der letzten Tage, Tag payment-ok) und mit GoCardless und PayPal.
            Adyen bietet keine Abfrage – dort meldet die App Abbuchungen ohne Ergebnis. Abweichungen
            gehen per Mail an die „E-Mail für Hinweise an Brandnooz“ (Kundenportal → Einstellungen).
            Der Abgleich ändert nichts.
          </s-paragraph>
          <s-stack direction="inline">
            <RunNow />
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading={run ? `Lauf vom ${dateTime(run.createdAt)}` : "Letzter Lauf"}>
        {!run ? (
          <s-paragraph>Noch kein Abgleich gelaufen.</s-paragraph>
        ) : (
          <s-stack gap="base">
            <s-stack direction="inline" gap="base" alignItems="center">
              <s-badge
                tone={
                  run.status === "failed"
                    ? "critical"
                    : run.errors > 0
                      ? "critical"
                      : run.total > 0
                        ? "warning"
                        : "success"
                }
              >
                {run.status === "failed"
                  ? "unvollständig"
                  : run.total === 0
                    ? "keine Abweichung"
                    : `${run.errors} Fehler, ${run.total - run.errors} Warnungen`}
              </s-badge>
              {run.mailedTo ? <s-text color="subdued">{`Mail an ${run.mailedTo}`}</s-text> : null}
            </s-stack>
            {run.checked ? (
              <s-text color="subdued">
                {`Geprüft: ${run.checked.contracts} Abos, ${run.checked.cycles} Abbuchungen, Shopify ${run.checked.shopify ?? "–"} Verträge, ${run.checked.orders ?? "–"} Bestellungen${Object.entries(
                  run.checked.payments,
                )
                  .map(([k, n]) => `, ${k} ${n ?? "–"}`)
                  .join("")}`}
              </s-text>
            ) : null}
            {(run.checked?.notes ?? []).map((n) => (
              <s-banner key={n} tone="warning">
                {n}
              </s-banner>
            ))}
            {run.total > 0 ? <s-text>{summaryText(run.summary)}</s-text> : null}
            {run.findings.length > 0 ? (
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">Abo</s-table-header>
                  <s-table-header>Lieferung</s-table-header>
                  <s-table-header>Art</s-table-header>
                  <s-table-header>Details</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {run.findings.map((f, i) => (
                    <s-table-row key={i}>
                      <s-table-cell>
                        {f.contractId ? (
                          <s-link href={`/abos/${f.contractId}`}>{`Abo ${f.number}`}</s-link>
                        ) : (
                          "–"
                        )}
                      </s-table-cell>
                      <s-table-cell>{f.cycle ?? "–"}</s-table-cell>
                      <s-table-cell>
                        <s-badge tone={f.level === "fehler" ? "critical" : "warning"}>
                          {FINDING_KINDS[f.code]?.label ?? f.code}
                        </s-badge>
                      </s-table-cell>
                      <s-table-cell>{f.message}</s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
            ) : null}
            {run.total > run.findings.length ? (
              <s-text color="subdued">{`Gezeigt: die ersten ${run.findings.length} von ${run.total}.`}</s-text>
            ) : null}
          </s-stack>
        )}
      </s-section>

      {data.runs.length > 1 ? (
        <s-section heading="Frühere Läufe">
          <s-stack gap="small-200">
            {data.runs.map((r) => (
              <s-link key={r.id} href={`/abgleich?lauf=${r.id}`}>
                {`${dateTime(r.createdAt)} · ${r.kind === "manual" ? "von Hand" : "täglich"} · ${
                  r.status === "failed"
                    ? "unvollständig"
                    : r.total === 0
                      ? "ok"
                      : `${r.errors} Fehler, ${r.total - r.errors} Warnungen`
                }`}
              </s-link>
            ))}
          </s-stack>
        </s-section>
      ) : null}

      <s-section heading="Trockenlauf vor dem Stichtag">
        <s-stack gap="base">
          <s-paragraph>
            {`Für umgezogene Abos, die noch die Altplattform abrechnet: Welche Abbuchungen würde die App an diesem Tag mit welchem Betrag machen? Nichts wird gebucht oder gespeichert. Vorschlag: der nächste 21.`}
          </s-paragraph>
          <DryRunForm defaultDay={next21(today)} />
        </s-stack>
      </s-section>
    </s-page>
  );
}
