import {
  addMonths,
  berlinDay,
  defaultEdition,
  editionsOnSale,
  isHolidayRegion,
  isMonth,
} from "@bnz-abo/core";
import { getShopSettings, listEditions, withShop, type EditionRow } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { db } from "@/lib/db";
import { SessionBounce } from "../session-bounce";
import {
  DefaultEditionsButton,
  DeleteEditionButton,
  EditionForm,
  StartSettingsForm,
} from "./forms";

const dayFormat = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "UTC",
});
const formatDay = (day: string) => dayFormat.format(new Date(`${day}T12:00:00Z`));

function StatusBadge({
  edition,
  today,
  onSale,
}: {
  edition: EditionRow;
  today: string;
  onSale: Set<string>;
}) {
  if (onSale.has(edition.month)) return <s-badge tone="success">Im Verkauf</s-badge>;
  if (edition.saleFrom > today) return <s-badge tone="info">Geplant</s-badge>;
  return <s-badge>Vorbei</s-badge>;
}

/**
 * Ausgaben (Box eines Monats) mit Verkaufsfenster und Lieferhinweis; darunter die Regeln für den
 * ersten Abbuchungstermin (Welpenschutz, Feiertage).
 */
export default async function EditionsPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const monat = (await searchParams).monat;

  const { editions, settings } = await withShop(db(), ctx.shopId, async (tx) => ({
    editions: await listEditions(tx),
    settings: await getShopSettings(tx, ctx.shopId),
  }));
  const today = berlinDay(new Date());
  const onSale = new Set(editionsOnSale(editions, today).map((e) => e.month));
  const editing =
    typeof monat === "string" && isMonth(monat)
      ? editions.find((e) => e.month === monat)
      : undefined;
  const nextMonth = editions.at(-1)
    ? defaultEdition(addMonths(editions.at(-1)!.month, 1))
    : defaultEdition(today.slice(0, 7));
  // Vergangene Ausgaben: nur die letzten drei zeigen
  const past = editions.filter((e) => e.saleUntil < today);
  const shown = [...past.slice(-3), ...editions.filter((e) => e.saleUntil >= today)];

  return (
    <s-page heading="Ausgaben">
      <s-section heading="Ausgaben im Shop">
        <s-stack gap="base">
          <s-paragraph>
            Im Produkt-Block wählt der Kunde eine Ausgabe, die gerade im Verkauf ist. Die
            Erstbestellung bezahlt diese Box, die nächste Abbuchung ist am festen Termin im Monat
            der Ausgabe – wer die nächste Ausgabe wählt, zahlt also erst einen Monat später.
          </s-paragraph>
          {shown.length === 0 ? (
            <s-paragraph>Noch keine Ausgaben angelegt.</s-paragraph>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">Ausgabe</s-table-header>
                <s-table-header>Im Verkauf</s-table-header>
                <s-table-header>Lieferhinweis</s-table-header>
                <s-table-header>Status</s-table-header>
                <s-table-header></s-table-header>
              </s-table-header-row>
              <s-table-body>
                {shown.map((e) => (
                  <s-table-row key={e.month}>
                    <s-table-cell>
                      <s-link href={`/ausgaben?monat=${e.month}`}>{e.title}</s-link>
                    </s-table-cell>
                    <s-table-cell>
                      {formatDay(e.saleFrom)} – {formatDay(e.saleUntil)}
                    </s-table-cell>
                    <s-table-cell>{e.deliveryNote || "–"}</s-table-cell>
                    <s-table-cell>
                      <StatusBadge edition={e} today={today} onSale={onSale} />
                    </s-table-cell>
                    <s-table-cell>
                      <DeleteEditionButton month={e.month} />
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
          {onSale.size === 0 && (
            <s-banner tone="warning">
              Heute ist keine Ausgabe im Verkauf – der Produkt-Block bietet dann keine Wahl an, der
              erste Termin wird ohne Ausgabe berechnet.
            </s-banner>
          )}
          <DefaultEditionsButton />
        </s-stack>
      </s-section>

      <s-section heading={editing ? `${editing.title} bearbeiten` : "Ausgabe anlegen"}>
        <EditionForm
          key={editing?.month ?? "neu"}
          edition={editing ?? nextMonth}
          isNew={!editing}
        />
      </s-section>

      <s-section heading="Erster Termin nach dem Abschluss">
        <StartSettingsForm
          settings={{
            puppyProtectionDays: settings.puppyProtectionDays,
            puppyProtectionMode: settings.puppyProtectionMode === "next" ? "next" : "shift",
            holidayRegion: isHolidayRegion(settings.holidayRegion) ? settings.holidayRegion : "DE",
          }}
        />
      </s-section>
    </s-page>
  );
}
