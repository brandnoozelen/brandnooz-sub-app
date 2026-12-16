import {
  MAIL_PLACEHOLDERS,
  MAIL_TEMPLATES,
  placeholdersFor,
  type MailTemplateKey,
} from "@bnz-abo/core";
import {
  MAIL_STATUSES,
  listMailTemplateTexts,
  listOutbox,
  outboxCounts,
  withShop,
} from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { MAIL_STATUS_LABEL, dateTime } from "@/lib/admin/labels";
import { db } from "@/lib/db";
import { SessionBounce } from "../session-bounce";
import { smtpConfigured } from "@/lib/mail/smtp";
import { MailTemplateForm, RetryMailButton } from "./forms";

/** Mails, die die Abo-App tatsächlich verschickt (an Kunden) */
const USED: MailTemplateKey[] = [
  "subscription_welcome",
  "subscription_reminder",
  "subscription_payment_failed",
  "subscription_chargeback",
  "subscription_changed",
  "subscription_paused",
  "subscription_prepaid_ending",
  "subscription_gift",
  "subscription_ended",
  "subscription_portal_link",
  "cancellation_confirmation",
  "cancellation_decided",
  "cool_vouchers",
  "subscription_migrated",
];

/** Interne Mails an Brandnooz (ohne eigene Vorlage) */
const INTERNAL: Record<string, string> = {
  cancellation_notification: "Kündigung (Hinweis an Brandnooz)",
  customer_data_request: "DSGVO-Auskunft (an Brandnooz)",
  reconcile_alert: "Abgleich: Abweichungen (an Brandnooz)",
};

const templateLabel = (key: string) =>
  key in MAIL_TEMPLATES ? MAIL_TEMPLATES[key as MailTemplateKey].label : (INTERNAL[key] ?? key);

/**
 * Mails (A7): Ausgang mit Status und eigene Texte je Vorlage. Verschickt wird per SMTP
 * (Entscheidung 55); ohne SMTP-Zugang bleiben neue Mails „wartet auf Versand“.
 */
export default async function MailsPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const params = await searchParams;
  const status = MAIL_STATUSES.find((s) => s === params.status);
  const template =
    typeof params.vorlage === "string" && params.vorlage ? params.vorlage : undefined;
  const { outbox, counts, texts } = await withShop(db(), ctx.shopId, async (tx) => ({
    outbox: await listOutbox(tx, { status, template }),
    counts: await outboxCounts(tx),
    texts: new Map((await listMailTemplateTexts(tx)).map((t) => [t.key, t])),
  }));

  return (
    <s-page heading="Mails">
      <s-section heading="Ausgang">
        <s-stack gap="small-200">
          {smtpConfigured() ? (
            <s-banner tone="info">
              Mails gehen per SMTP raus, meist innerhalb einer Minute. Schlägt der Versand fehl,
              versucht die App es bis zu fünfmal mit wachsendem Abstand.
            </s-banner>
          ) : (
            <s-banner tone="warning">
              Es ist noch kein SMTP-Zugang eingetragen. Mails werden gesammelt und gehen raus,
              sobald er auf dem Server eingerichtet ist (veraltete werden dann übersprungen).
            </s-banner>
          )}
          <s-stack direction="inline" gap="small-200">
            <s-button href="/mails" variant="tertiary">
              Alle
            </s-button>
            {MAIL_STATUSES.map((s) => (
              <s-button key={s} href={`/mails?status=${s}`} variant="tertiary">
                {`${MAIL_STATUS_LABEL[s]?.[0] ?? s} (${counts[s] ?? 0})`}
              </s-button>
            ))}
          </s-stack>
          {outbox.length === 0 ? (
            <s-paragraph>Keine Mails.</s-paragraph>
          ) : (
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">Angelegt</s-table-header>
                <s-table-header>Mail</s-table-header>
                <s-table-header>An</s-table-header>
                <s-table-header>Abo</s-table-header>
                <s-table-header>Status</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {outbox.map(({ mail, number }) => {
                  const [label, tone] = MAIL_STATUS_LABEL[mail.status] ?? [mail.status, "neutral"];
                  return (
                    <s-table-row key={mail.id}>
                      <s-table-cell>{dateTime(mail.createdAt)}</s-table-cell>
                      <s-table-cell>
                        <s-link href={`/mails?vorlage=${mail.template}`}>
                          {templateLabel(mail.template)}
                        </s-link>
                      </s-table-cell>
                      <s-table-cell>{mail.recipient}</s-table-cell>
                      <s-table-cell>
                        {number !== null && mail.contractId ? (
                          <s-link href={`/abos/${mail.contractId}`}>Abo {number}</s-link>
                        ) : (
                          "–"
                        )}
                      </s-table-cell>
                      <s-table-cell>
                        <s-badge tone={tone}>{label}</s-badge>
                        {mail.error ? ` ${mail.error}` : ""}
                        {mail.status === "failed" ? <RetryMailButton id={mail.id} /> : null}
                      </s-table-cell>
                    </s-table-row>
                  );
                })}
              </s-table-body>
            </s-table>
          )}
        </s-stack>
      </s-section>

      <s-section heading="Vorlagen">
        <s-paragraph>
          Betreff, Überschrift und je ein eigener Absatz am Anfang und am Ende. Was rechtlich nötig
          ist (Beträge, Termine, SEPA-Vorabankündigung, Kündigungshinweis, Links), bleibt fest.
          Leere Felder = Standardtext.
        </s-paragraph>
      </s-section>
      {USED.map((key) => {
        const t = texts.get(key);
        return (
          <s-section key={key} heading={MAIL_TEMPLATES[key].label}>
            <s-stack gap="small-200">
              <s-text color="subdued">{MAIL_TEMPLATES[key].when}</s-text>
              <s-text color="subdued">
                Platzhalter:{" "}
                {placeholdersFor(key)
                  .map((p) => `{${p}} ${MAIL_PLACEHOLDERS[p]}`)
                  .join(" · ")}
              </s-text>
              <MailTemplateForm
                view={{
                  key,
                  subject: t?.subject ?? "",
                  heading: t?.heading ?? "",
                  intro: t?.intro ?? "",
                  outro: t?.outro ?? "",
                }}
              />
            </s-stack>
          </s-section>
        );
      })}
    </s-page>
  );
}
