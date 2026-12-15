import { berlinDay, formatPrice, pausesThisYear } from "@bnz-abo/core";
import { getContractDetail, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import {
  ACTOR_LABEL,
  CYCLE_LABEL,
  MAIL_STATUS_LABEL,
  PROVIDER_LABEL,
  STATUS_LABEL,
  adminUrl,
  dateOnly,
  dateTime,
  eventLabel,
} from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "../../session-bounce";
import { ContractActions, DecideCancellationForm, RefundForm } from "../forms";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

interface Props {
  params: Promise<{ id: string }>;
  searchParams: AdminSearchParams;
}

/** Wichtige Angaben aus dem Verlauf in einer Zeile (ohne interne Kennungen) */
function eventDetails(details: Record<string, unknown>): string {
  const parts: string[] = [];
  const text = (key: string) => (typeof details[key] === "string" ? String(details[key]) : null);
  const when = (key: string) => {
    const v = text(key);
    return v && !Number.isNaN(Date.parse(v)) ? dateOnly(new Date(v)) : null;
  };
  if (text("via")) parts.push(`über ${text("via")}`);
  if (text("reasonLabel") ?? text("reason"))
    parts.push(`Grund: ${text("reasonLabel") ?? text("reason")}`);
  if (when("until")) parts.push(`bis ${when("until")}`);
  if (when("to")) parts.push(`neu ${when("to")}`);
  if (when("next")) parts.push(`nächste Abbuchung ${when("next")}`);
  if (typeof details.endsAfterDelivery === "number")
    parts.push(`endet nach der ${details.endsAfterDelivery}. Lieferung`);
  if (typeof details.amount === "number") parts.push(formatPrice(details.amount));
  if (typeof details.cycle === "number") parts.push(`Lieferung ${details.cycle}`);
  if (text("note")) parts.push(`Notiz: ${text("note")}`);
  if (text("error")) parts.push(`Fehler: ${text("error")}`);
  if (text("by")) parts.push(`durch ${text("by")}`);
  return parts.join(" · ");
}

export default async function ContractPage({ params, searchParams }: Props) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const { id } = await params;
  const detail = UUID.test(id)
    ? await withShop(db(), ctx.shopId, (tx) => getContractDetail(tx, id))
    : null;
  if (!detail) {
    return (
      <s-page heading="Abo nicht gefunden">
        <s-section>
          <s-paragraph>Dieses Abo gibt es nicht (mehr).</s-paragraph>
          <s-button href="/abos">Zur Liste</s-button>
        </s-section>
      </s-page>
    );
  }
  const { contract: c, lines, cycles, events, mails, refunds } = detail;
  const now = new Date();
  const [label, tone] = STATUS_LABEL[c.status];
  const customer = adminUrl(ctx.shop, c.shopifyCustomerGid);
  const shopifyContract = adminUrl(ctx.shop, c.shopifyContractGid);
  const refunded = (cycle: number) =>
    refunds
      .filter((r) => r.cycle === cycle && r.status !== "failed")
      .reduce((s, r) => s + r.amount, 0);
  const facts: [string, string][] = [
    [
      "Plan",
      `${c.terms.name}${detail.planName && detail.planName !== c.terms.name ? ` (heute: ${detail.planName})` : ""}`,
    ],
    ["Abrechnung", PROVIDER_LABEL[c.billingProvider]],
    [
      "Stichtag",
      c.billingFrom
        ? `App bucht ab ${dateOnly(new Date(`${c.billingFrom}T12:00:00Z`))}`
        : "Noch keiner – die Altplattform rechnet ab",
    ],
    ["Beginn", dateOnly(c.startedAt)],
    ["Nächste Abbuchung", c.nextBillingAt ? dateTime(c.nextBillingAt) : "–"],
    ["Bezahlte Lieferungen", String(c.deliveries)],
    ["Pausen dieses Jahr", String(pausesThisYear(c, now))],
  ];
  if (c.prepaidThrough !== null)
    facts.push(["Prepaid bezahlt bis Lieferung", String(c.prepaidThrough)]);
  if (c.cancelledAt)
    facts.push([
      "Gekündigt",
      `${dateTime(c.cancelledAt)}${c.endsAfterDelivery !== null ? `, endet nach der ${c.endsAfterDelivery}. Lieferung` : ""}${c.cancelReason ? ` – ${c.cancelReason}` : ""}`,
    ]);
  if (c.retentionDiscount)
    facts.push([
      "Rückhalterabatt",
      `${c.retentionDiscount.percent} % auf Lieferung ${c.retentionDiscount.fromDelivery}–${c.retentionDiscount.toDelivery}`,
    ]);
  if (c.giftInfo) facts.push(["Geschenk", `von ${c.giftInfo.from ?? "–"}`]);
  if (c.startEdition) facts.push(["Startausgabe", c.startEdition]);
  if (c.importRef) facts.push(["Herkunft", c.importRef]);
  const openCancellations = detail.cancellations.filter((k) => !k.applied && !k.decision);

  return (
    <s-page heading={`Abo ${c.number}`}>
      <s-button slot="secondary-actions" href="/abos">
        Zur Liste
      </s-button>
      <s-section>
        <s-stack gap="small-200">
          <s-stack direction="inline" gap="small-200">
            <s-badge tone={tone}>{label}</s-badge>
            {c.billingFrom === null && <s-badge tone="info">Altplattform</s-badge>}
          </s-stack>
          <s-paragraph>
            {c.email}
            {customer && (
              <>
                {" · "}
                <s-link href={customer} target="_blank">
                  Kunde in Shopify
                </s-link>
              </>
            )}
            {shopifyContract && (
              <>
                {" · "}
                <s-link href={shopifyContract} target="_blank">
                  Vertrag in Shopify
                </s-link>
              </>
            )}
          </s-paragraph>
          <s-grid gridTemplateColumns="1fr 2fr" gap="small-200">
            {facts.flatMap(([k, v]) => [
              <s-text key={`${k}-k`} color="subdued">
                {k}
              </s-text>,
              <s-text key={`${k}-v`}>{v}</s-text>,
            ])}
          </s-grid>
        </s-stack>
      </s-section>

      {openCancellations.map((k) => (
        <s-section key={k.id} heading="Kündigung prüfen">
          <s-stack gap="small-200">
            <s-paragraph>
              {k.kind === "extraordinary" ? "Außerordentliche" : "Ordentliche"} Kündigung von{" "}
              {k.name} ({k.email}), eingegangen {dateTime(k.receivedAt)}
              {k.effectiveDate
                ? `, gewünscht zum ${dateOnly(new Date(`${k.effectiveDate}T12:00:00Z`))}`
                : ""}
              .{k.reason ? ` Grund: ${k.reason}` : ""}
            </s-paragraph>
            <DecideCancellationForm cancellationId={k.id} needsNumber={false} />
          </s-stack>
        </s-section>
      ))}

      <s-section heading="Aktionen">
        <ContractActions
          view={{
            id: c.id,
            status: c.status,
            shopifyBills: c.billingProvider === "shopify" && c.shopifyContractGid !== null,
            nextDay: c.nextBillingAt
              ? berlinDay(c.nextBillingAt)
              : berlinDay(new Date(now.getTime() + DAY_MS)),
            tomorrow: berlinDay(new Date(now.getTime() + DAY_MS)),
            charging: detail.charging,
            retryPending: cycles.some((y) => y.status === "scheduled" && y.attempts > 0),
          }}
        />
      </s-section>

      <s-section heading="Positionen">
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Artikel</s-table-header>
            <s-table-header>SKU</s-table-header>
            <s-table-header format="numeric">Menge</s-table-header>
            <s-table-header format="currency">Stückpreis</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {lines.map((l) => (
              <s-table-row key={l.id}>
                <s-table-cell>{l.title}</s-table-cell>
                <s-table-cell>{l.sku || "–"}</s-table-cell>
                <s-table-cell>{l.quantity}</s-table-cell>
                <s-table-cell>
                  {formatPrice(l.basePrice)}
                  {l.pendingPrice !== null && l.pendingFrom
                    ? ` → ${formatPrice(l.pendingPrice)} ab ${dateOnly(l.pendingFrom)}`
                    : ""}
                </s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
      </s-section>

      <s-section heading="Abbuchungen">
        {cycles.length === 0 ? (
          <s-paragraph>Noch keine Abbuchung durch die App.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Lieferung</s-table-header>
              <s-table-header>Termin</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header format="currency">Betrag</s-table-header>
              <s-table-header>Details</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {cycles.map((y) => {
                const [cl, ct] = CYCLE_LABEL[y.status] ?? [y.status, "neutral"];
                const order = adminUrl(ctx.shop, y.shopifyOrderGid);
                const back = refunded(y.cycle);
                const canRefund =
                  c.billingProvider !== "shopify" &&
                  y.status === "paid" &&
                  y.providerPaymentId &&
                  !y.chargedBackAt &&
                  back < y.amount;
                return (
                  <s-table-row key={y.cycle}>
                    <s-table-cell>{y.cycle}</s-table-cell>
                    <s-table-cell>{dateTime(y.dueAt)}</s-table-cell>
                    <s-table-cell>
                      <s-stack direction="inline" gap="small-200">
                        <s-badge tone={ct}>{cl}</s-badge>
                        {y.chargedBackAt && <s-badge tone="critical">Rücklastschrift</s-badge>}
                        {back > 0 && <s-badge>{`${formatPrice(back)} erstattet`}</s-badge>}
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>{formatPrice(y.amount)}</s-table-cell>
                    <s-table-cell>
                      <s-stack gap="small-200">
                        <s-text>
                          {[
                            y.attempts > 0 ? `${y.attempts} Versuch(e)` : null,
                            y.retryAt ? `nächster Versuch ${dateTime(y.retryAt)}` : null,
                            y.lastError,
                            y.providerPaymentId ? `Zahlung ${y.providerPaymentId}` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "–"}
                        </s-text>
                        {order && (
                          <s-link href={order} target="_blank">
                            Bestellung in Shopify
                          </s-link>
                        )}
                        {canRefund && (
                          <RefundForm
                            id={c.id}
                            cycle={y.cycle}
                            max={formatPrice(y.amount - back)}
                          />
                        )}
                      </s-stack>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
        {c.billingProvider === "shopify" && (
          <s-paragraph>
            Erstattungen bei Abbuchung über Shopify (Weg A) laufen in der Bestellung in Shopify.
          </s-paragraph>
        )}
      </s-section>

      {refunds.length > 0 && (
        <s-section heading="Erstattungen">
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Beauftragt</s-table-header>
              <s-table-header>Lieferung</s-table-header>
              <s-table-header format="currency">Betrag</s-table-header>
              <s-table-header>Status</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {refunds.map((r) => (
                <s-table-row key={r.id}>
                  <s-table-cell>{dateTime(r.createdAt)}</s-table-cell>
                  <s-table-cell>{r.cycle}</s-table-cell>
                  <s-table-cell>{formatPrice(r.amount)}</s-table-cell>
                  <s-table-cell>
                    <s-badge
                      tone={
                        r.status === "done"
                          ? "success"
                          : r.status === "failed"
                            ? "critical"
                            : "info"
                      }
                    >
                      {r.status === "done"
                        ? "Erstattet"
                        : r.status === "failed"
                          ? "Gescheitert"
                          : "Läuft"}
                    </s-badge>{" "}
                    {r.error ?? r.reason}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      )}

      <s-section heading="Verlauf">
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Wann</s-table-header>
            <s-table-header>Was</s-table-header>
            <s-table-header>Wer</s-table-header>
            <s-table-header>Details</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {events.map((e) => (
              <s-table-row key={e.id}>
                <s-table-cell>{dateTime(e.createdAt)}</s-table-cell>
                <s-table-cell>{eventLabel(e.type)}</s-table-cell>
                <s-table-cell>{ACTOR_LABEL[e.actor] ?? e.actor}</s-table-cell>
                <s-table-cell>{eventDetails(e.details)}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
      </s-section>

      <s-section heading="Mails">
        {mails.length === 0 ? (
          <s-paragraph>Keine Mails zu diesem Abo.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Angelegt</s-table-header>
              <s-table-header>Vorlage</s-table-header>
              <s-table-header>An</s-table-header>
              <s-table-header>Status</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {mails.map((m) => {
                const [ml, mt] = MAIL_STATUS_LABEL[m.status] ?? [m.status, "neutral"];
                return (
                  <s-table-row key={m.id}>
                    <s-table-cell>{dateTime(m.createdAt)}</s-table-cell>
                    <s-table-cell>{m.template}</s-table-cell>
                    <s-table-cell>{m.recipient}</s-table-cell>
                    <s-table-cell>
                      <s-badge tone={mt}>{ml}</s-badge>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}
