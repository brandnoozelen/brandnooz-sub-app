import { addMonths, atBerlinDay, formatPrice, monthKey } from "@bnz-abo/core";
import { billingCalendar, forecastMonths, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { PROVIDER_LABEL, dayLabel, monthLabel } from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "../../session-bounce";

const MONTHS = 6;
const MIDNIGHT = new Date("2000-01-01T00:00:00+01:00");

/**
 * Kalender und Prognose: je Monat, was die App abbucht und was noch die Altplattform (vor dem
 * Stichtag); je Tag eines Monats Ist (bezahlt, fehlgeschlagen) und Soll (offen, vorausgerechnet).
 * Beträge ohne Versand.
 */
export default async function CalendarPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const now = new Date();
  const requested = (await searchParams).monat;
  const month =
    typeof requested === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(requested)
      ? requested
      : monthKey(now);
  const from = atBerlinDay(`${month}-01`, MIDNIGHT)!;
  const to = new Date(atBerlinDay(`${addMonths(month, 1)}-01`, MIDNIGHT)!.getTime() - 1);
  const { months, days } = await withShop(db(), ctx.shopId, async (tx) => ({
    months: await forecastMonths(tx, MONTHS, now),
    days: await billingCalendar(tx, from, to),
  }));

  return (
    <s-page heading="Kalender und Prognose">
      <s-section heading={`Prognose der nächsten ${MONTHS} Monate`}>
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Monat</s-table-header>
            <s-table-header format="numeric">Abbuchungen App</s-table-header>
            <s-table-header format="currency">Summe App</s-table-header>
            <s-table-header format="numeric">Noch Altplattform</s-table-header>
            <s-table-header format="currency">Summe Altplattform</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {months.map((m) => (
              <s-table-row key={m.month}>
                <s-table-cell>
                  <s-link href={`/abos/kalender?monat=${m.month}`}>{monthLabel(m.month)}</s-link>
                </s-table-cell>
                <s-table-cell>{m.app.count}</s-table-cell>
                <s-table-cell>{formatPrice(m.app.sum)}</s-table-cell>
                <s-table-cell>{m.legacy.count}</s-table-cell>
                <s-table-cell>{formatPrice(m.legacy.sum)}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        <s-paragraph>
          Vorausgerechnet im Takt der Abos, mit Rabattstaffel und angekündigten Preisen, ohne
          Versand. Pausierte Abos zählen erst, wenn sie fortgesetzt sind.
        </s-paragraph>
      </s-section>

      <s-section heading={monthLabel(month)}>
        <s-stack direction="inline" gap="small-200">
          <s-button href={`/abos/kalender?monat=${addMonths(month, -1)}`} variant="tertiary">
            Vormonat
          </s-button>
          <s-button href={`/abos/kalender?monat=${addMonths(month, 1)}`} variant="tertiary">
            Nächster Monat
          </s-button>
        </s-stack>
        {days.length === 0 ? (
          <s-paragraph>Keine Abbuchungen in diesem Monat.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Tag</s-table-header>
              <s-table-header>Geplant (App)</s-table-header>
              <s-table-header>Offen</s-table-header>
              <s-table-header>Bezahlt</s-table-header>
              <s-table-header>Fehlgeschlagen</s-table-header>
              <s-table-header>Altplattform</s-table-header>
              <s-table-header>Je Anbieter</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {days.map((d) => (
                <s-table-row key={d.day}>
                  <s-table-cell>
                    <s-link href={`/abos?am=${d.day}`}>{dayLabel(d.day)}</s-link>
                  </s-table-cell>
                  <s-table-cell>
                    {d.planned.count > 0
                      ? `${d.planned.count} · ${formatPrice(d.planned.sum)}`
                      : "–"}
                  </s-table-cell>
                  <s-table-cell>
                    {d.open.count > 0 ? `${d.open.count} · ${formatPrice(d.open.sum)}` : "–"}
                  </s-table-cell>
                  <s-table-cell>
                    {d.paid.count > 0 ? `${d.paid.count} · ${formatPrice(d.paid.sum)}` : "–"}
                  </s-table-cell>
                  <s-table-cell>
                    {d.failed.count > 0 ? `${d.failed.count} · ${formatPrice(d.failed.sum)}` : "–"}
                  </s-table-cell>
                  <s-table-cell>{d.legacy.count > 0 ? d.legacy.count : "–"}</s-table-cell>
                  <s-table-cell>
                    {Object.entries(d.byProvider)
                      .map(([p, n]) => `${PROVIDER_LABEL[p as keyof typeof PROVIDER_LABEL]} ${n}`)
                      .join(", ") || "–"}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}
