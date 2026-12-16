import { contracts, inArray, openCancellations, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { dateOnly, dateTime } from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "../../session-bounce";
import { DecideCancellationForm } from "../forms";

/**
 * Kündigungen aus dem Kündigungsbutton, die nicht sofort wirksam wurden: außerordentlich, mit
 * Wunschtermin oder ohne passendes Abo (Tippfehler bei Nummer oder E-Mail). Älteste zuerst.
 */
export default async function CancellationsPage({
  searchParams,
}: {
  searchParams: AdminSearchParams;
}) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const { open, numbers } = await withShop(db(), ctx.shopId, async (tx) => {
    const open = await openCancellations(tx);
    const ids = open.map((k) => k.contractId).filter((id): id is string => id !== null);
    const rows = ids.length
      ? await tx
          .select({ id: contracts.id, number: contracts.number })
          .from(contracts)
          .where(inArray(contracts.id, ids))
      : [];
    return { open, numbers: new Map(rows.map((r) => [r.id, r.number])) };
  });

  return (
    <s-page heading="Kündigungen prüfen">
      <s-button slot="secondary-actions" href="/abos">
        Zur Liste
      </s-button>
      {open.length === 0 ? (
        <s-section>
          <s-paragraph>
            Keine offenen Kündigungen. Ordentliche Kündigungen wirken sofort.
          </s-paragraph>
        </s-section>
      ) : (
        open.map((k) => {
          const number = k.contractId ? numbers.get(k.contractId) : undefined;
          return (
            <s-section
              key={k.id}
              heading={`${k.kind === "extraordinary" ? "Außerordentlich" : "Ordentlich"} – ${k.name}`}
            >
              <s-stack gap="small-200">
                <s-paragraph>
                  Eingegangen {dateTime(k.receivedAt)} · {k.email} · Angabe zum Vertrag: „
                  {k.contract}“
                  {k.effectiveDate
                    ? ` · gewünscht zum ${dateOnly(new Date(`${k.effectiveDate}T12:00:00Z`))}`
                    : ""}
                </s-paragraph>
                {k.reason && <s-paragraph>Grund: {k.reason}</s-paragraph>}
                {number !== undefined ? (
                  <s-link href={`/abos/${k.contractId}`}>Zu Abo {number}</s-link>
                ) : (
                  <s-banner tone="warning">
                    Passt zu keinem Abo. Bitte das Abo über die E-Mail suchen und die Nummer
                    eintragen.
                  </s-banner>
                )}
                <DecideCancellationForm cancellationId={k.id} needsNumber={number === undefined} />
              </s-stack>
            </s-section>
          );
        })
      )}
    </s-page>
  );
}
