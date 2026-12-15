import { formatPrice } from "@bnz-abo/core";
import { batchProblems, listBatches, mappingCounts, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { PROVIDER_LABEL, dateTime } from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "../session-bounce";
import { BatchActions, MappingForm, MigrationFileForm } from "./forms";

const STATE: Record<string, string> = {
  pending: "wartet",
  created: "angelegt",
  failed: "Fehler",
  unchecked: "ungeprüft",
  ok: "ok",
  not_needed: "nicht nötig",
};

const counts = (r: Record<string, number>) =>
  Object.entries(r)
    .map(([k, n]) => `${STATE[k] ?? k} ${n}`)
    .join(", ") || "–";

/**
 * Umzug aus der Altplattform (A9): Zuordnung hochladen, Export prüfen und importieren (Abos ohne
 * Abbuchung), in Shopify anlegen, Referenzen prüfen, je Kohorte mit Stichtag aktivieren.
 */
export default async function MigrationPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const params = await searchParams;
  const selected = typeof params.lauf === "string" ? params.lauf : null;
  const data = await withShop(db(), ctx.shopId, async (tx) => ({
    mapping: await mappingCounts(tx),
    batches: await listBatches(tx),
    problems: selected && /^[0-9a-f-]{36}$/.test(selected) ? await batchProblems(tx, selected) : [],
  }));

  return (
    <s-page heading="Umzug">
      <s-section>
        <s-paragraph>
          1. Zuordnungen hochladen. 2. Export der Altplattform (abos.csv) im Probelauf prüfen. 3.
          Importieren: Die Abos entstehen in der App und in Shopify, aber ohne Abbuchung – die
          Altplattform rechnet weiter ab. 4. Zahlungsreferenzen prüfen lassen. 5. Kohorte mit
          Stichtag aktivieren: Ab dann bucht nur noch die App ab, jeder Kunde bekommt die Mail „Abo
          umgezogen“. Bis zur Aktivierung lässt sich ein Lauf zurücknehmen.
        </s-paragraph>
      </s-section>

      <s-section heading="Zuordnung">
        <s-stack gap="base">
          <s-paragraph>
            {`Gespeichert: ${data.mapping.editions} Boxen, ${data.mapping.offers} Angebote. Vorlagen: docs/umzug/zuordnung-varianten.csv (Spalte shopify_variant_gid) und zuordnung-plaene.csv (app_plan_id oder shopify_selling_plan_gid). Ein Upload ersetzt die bisherige Zuordnung.`}
          </s-paragraph>
          <MappingForm kind="editions" label="Boxen → Varianten" />
          <MappingForm kind="offers" label="Angebote → Pläne" />
        </s-stack>
      </s-section>

      <s-section heading="Export prüfen und importieren">
        <MigrationFileForm />
      </s-section>

      <s-section heading="Läufe">
        {data.batches.length === 0 ? (
          <s-paragraph>Noch nichts importiert.</s-paragraph>
        ) : (
          <s-stack gap="large">
            {data.batches.map((b) => {
              const open = b.contracts - b.activated;
              const ready =
                b.status === "imported" &&
                open > 0 &&
                (b.shopify.created ?? 0) === b.contracts &&
                (b.refs.unchecked ?? 0) + (b.refs.failed ?? 0) === 0;
              return (
                <s-box key={b.id} padding="base" border="base" borderRadius="base">
                  <s-stack gap="small-200">
                    <s-stack direction="inline" gap="base" alignItems="center">
                      <s-heading>{b.cohort}</s-heading>
                      <s-badge
                        tone={
                          b.status === "undone"
                            ? "neutral"
                            : b.activated === b.contracts && b.contracts > 0
                              ? "success"
                              : "info"
                        }
                      >
                        {b.status === "undone"
                          ? "zurückgenommen"
                          : b.status === "undoing"
                            ? "wird zurückgenommen"
                            : `${b.activated} von ${b.contracts} aktiviert`}
                      </s-badge>
                      <s-text color="subdued">{`${b.fileName} · ${dateTime(b.createdAt)}`}</s-text>
                    </s-stack>
                    <s-text>
                      {`Abgleich – Datei: ${b.report.ok} bereit, ${b.report.errors} Fehler, ${b.report.skipped} übersprungen, nächste Abbuchungen ${formatPrice(b.report.amount)} · App: ${b.contracts} Abos, ${formatPrice(b.amount)}`}
                    </s-text>
                    <s-text>
                      {`Abrechnung: ${Object.entries(b.byProvider)
                        .map(
                          ([k, n]) =>
                            `${PROVIDER_LABEL[k as keyof typeof PROVIDER_LABEL] ?? k} ${n}`,
                        )
                        .join(
                          ", ",
                        )} · Shopify: ${counts(b.shopify)} · Referenzen: ${counts(b.refs)}`}
                    </s-text>
                    {(b.shopify.failed ?? 0) + (b.refs.failed ?? 0) > 0 ? (
                      <s-link href={`/umzug?lauf=${b.id}`}>Probleme anzeigen</s-link>
                    ) : null}
                    {b.status === "imported" ? (
                      <BatchActions
                        batchId={b.id}
                        canActivate={ready}
                        canUndo={b.activated === 0}
                        failedShopify={b.shopify.failed ?? 0}
                        failedRefs={b.refs.failed ?? 0}
                      />
                    ) : null}
                  </s-stack>
                </s-box>
              );
            })}
          </s-stack>
        )}
      </s-section>

      {data.problems.length > 0 ? (
        <s-section heading="Probleme des Laufs">
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Abo</s-table-header>
              <s-table-header>Abo-ID alt</s-table-header>
              <s-table-header>Abrechnung</s-table-header>
              <s-table-header>Shopify</s-table-header>
              <s-table-header>Referenz</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.problems.map((p) => (
                <s-table-row key={p.contractId}>
                  <s-table-cell>
                    <s-link href={`/abos/${p.contractId}`}>{`Abo ${p.number}`}</s-link>
                  </s-table-cell>
                  <s-table-cell>{p.legacyId}</s-table-cell>
                  <s-table-cell>{PROVIDER_LABEL[p.provider]}</s-table-cell>
                  <s-table-cell>
                    {p.shopifyError ?? STATE[p.shopifyState] ?? p.shopifyState}
                  </s-table-cell>
                  <s-table-cell>{p.refError ?? STATE[p.refCheck] ?? p.refCheck}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      ) : null}
    </s-page>
  );
}
