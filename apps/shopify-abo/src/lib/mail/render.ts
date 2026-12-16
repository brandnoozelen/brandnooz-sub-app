import {
  applyMailTemplate,
  formatDeliveryDate,
  formatPrice,
  isMailTemplateKey,
  type GiftInfo,
  type MailParts,
  type MailTemplateText,
  type MailValues,
} from "@bnz-abo/core";
import type { Mail } from "./smtp";

/*
 * Mails der App rendern (Entscheidung 55): aus Vorlage, Daten der Mail (`mails.data`, beim
 * Einreihen festgehalten) und Abo wird Betreff, HTML und Text. Reine Funktion ohne Datenbank und
 * Netz. Eigene Texte des Shops (Seite „Mails“, `mail_templates`) ersetzen Betreff und Überschrift
 * und kommen als Absatz vor bzw. hinter den Standardtext; Beträge, Termine und Pflichtangaben
 * bleiben fest. Veraltete Mails (Erinnerung nach dem Termin, abgelaufener Anmeldelink, zu alt)
 * werden übersprungen statt verschickt (Entscheidung 22).
 */

export interface MailContract {
  number: number;
  planName: string;
  nextBillingAt: Date | null;
  giftInfo: GiftInfo | null;
}

export interface MailShop {
  /** Name des Shops, z. B. „brandnooz“ */
  name: string;
  /** Adresse des Onlineshops ohne / am Ende, z. B. https://www.brandnooz.de */
  url: string;
}

export interface RenderInput {
  template: string;
  data: Record<string, unknown>;
  recipient: string;
  createdAt: Date;
  contract: MailContract | null;
  shop: MailShop;
  /** Eigene Texte des Shops zu dieser Vorlage; null = Standard */
  custom: MailTemplateText | null;
  now: Date;
}

export type Rendered =
  | { skip: string }
  | (Pick<Mail, "subject" | "html" | "text" | "attachments"> & { internal: boolean });

/** Interne Mails an die Adresse für Hinweise (`alertEmail`) – ohne eigene Texte */
export const INTERNAL_MAILS = [
  "reconcile_alert",
  "cancellation_notification",
  "customer_data_request",
] as const;

const DAY = 24 * 60 * 60 * 1000;
/** Älter als das wird eine wartende Mail nicht mehr verschickt (z. B. wenn SMTP spät kommt) */
const MAX_AGE_DAYS: Record<string, number> = {
  subscription_welcome: 7,
  subscription_paused: 7,
  subscription_changed: 7,
  subscription_payment_failed: 7,
  reconcile_alert: 3,
};
const DEFAULT_MAX_AGE_DAYS = 30;

/* ---------- Werte ---------- */

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const date = (v: unknown): Date | null => {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};
const price = (v: unknown) => {
  const n = num(v);
  return n === null ? null : formatPrice(n);
};
const day = (d: Date | null) => (d ? formatDeliveryDate(d) : null);

const dateTime = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Berlin",
});
/** 16. Dezember 2026 um 14:03 Uhr */
const at = (d: Date) => `${dateTime.format(d).replace(", ", " um ")} Uhr`;

/* ---------- Bausteine ---------- */

interface Body extends MailParts {
  /** Zeilen einer kleinen Tabelle (Bezeichnung, Wert) unter dem Text */
  rows?: [string, string][];
  button?: { label: string; url: string };
  /** Fußzeile mit Portal und Kündigungsbutton (Mails zu einem Abo) */
  footer?: boolean;
}

function aboName(c: MailContract | null, data: Record<string, unknown>): string {
  const number = c?.number ?? num(data.number);
  if (!c) return number ? `dein Abo ${number}` : "dein Abo";
  return `dein Abo „${c.planName}“ (Nr. ${c.number})`;
}

function values(input: RenderInput): MailValues {
  const { data, contract } = input;
  const when =
    date(data.dueAt) ?? date(data.until) ?? date(data.billingFrom) ?? contract?.nextBillingAt;
  return {
    kunde: str(data.name) ?? undefined,
    shop: input.shop.name,
    abo: contract?.planName,
    abo_nummer: contract ? String(contract.number) : (str(data.contract) ?? undefined),
    lieferung: num(data.cycle) === null ? undefined : String(data.cycle),
    datum: day(when ?? null) ?? undefined,
    betrag: price(data.amount) ?? undefined,
    bestellnummer: str(data.orderName) ?? undefined,
  };
}

/* ---------- Mails an Kunden ---------- */

type Builder = (input: RenderInput) => Body | { skip: string };

const portal = (shop: MailShop) => `${shop.url}/apps/abo`;

const CUSTOMER: Record<string, Builder> = {
  subscription_welcome: ({ data, contract }) => {
    const next = date(data.nextBillingAt) ?? contract?.nextBillingAt ?? null;
    return {
      subject: "Willkommen – dein Abo läuft",
      heading: "Schön, dass du dabei bist!",
      paragraphs: [
        `Vielen Dank für deine Bestellung. ${cap(aboName(contract, data))} ist angelegt.`,
        next
          ? `Die nächste Abbuchung ist am ${day(next)}. Ein paar Tage vorher erinnern wir dich.`
          : "Wir melden uns vor der nächsten Lieferung.",
      ],
      footer: true,
    };
  },

  subscription_gift: ({ contract }) => {
    const from = contract?.giftInfo?.from.trim();
    const message = contract?.giftInfo?.message.trim();
    return {
      subject: from ? `${from} hat dir ein Abo geschenkt` : "Du hast ein Abo geschenkt bekommen",
      heading: "Ein Geschenk für dich",
      paragraphs: [
        `${from ? `${from} hat` : "Jemand hat"} dir ein Abo geschenkt${contract ? ` („${contract.planName}“)` : ""}. Deine Boxen kommen direkt zu dir nach Hause.`,
        ...(message ? [`Die Nachricht dazu: „${message}“`] : []),
      ],
    };
  },

  subscription_reminder: ({ data, contract, now }) => {
    const due = date(data.dueAt);
    if (due && due <= now) return { skip: "Termin schon vorbei" };
    const amount = price(data.amount);
    return {
      subject: `Deine nächste Lieferung am ${day(due)}`,
      heading: "Bald kommt deine nächste Box",
      paragraphs: [
        `Für ${aboName(contract, data)} buchen wir am ${day(due)}${amount ? ` ${amount}` : ""} ab${num(data.cycle) ? ` (Lieferung ${String(data.cycle)})` : ""}.`,
        "Möchtest du etwas ändern, zum Beispiel pausieren oder die Adresse anpassen? Das geht bis zum Termin in deinem Kundenkonto.",
      ],
      rows: [
        ["Abbuchung am", day(due) ?? "–"],
        ...(amount ? ([["Betrag", amount]] as [string, string][]) : []),
      ],
      footer: true,
    };
  },

  subscription_prepaid_ending: ({ data, contract, now }) => {
    const due = date(data.dueAt);
    if (due && due <= now) return { skip: "Termin schon vorbei" };
    const amount = price(data.amount);
    return {
      subject: "Deine im Voraus bezahlten Lieferungen sind bald aufgebraucht",
      heading: "Dein Prepaid-Zeitraum endet",
      paragraphs: [
        `Für ${aboName(contract, data)} sind die im Voraus bezahlten Lieferungen bald aufgebraucht.`,
        `Ab dann buchen wir je Lieferung${amount ? ` ${amount}` : ""} ab, zum ersten Mal am ${day(due)}.`,
      ],
      footer: true,
    };
  },

  subscription_payment_failed: ({ data, contract, now }) => {
    const amount = price(data.amount);
    const retry = date(data.retryAt);
    if (data.final !== true && retry && retry <= now)
      return { skip: "Nächster Versuch schon vorbei" };
    return {
      subject: "Deine Zahlung hat nicht geklappt",
      heading: "Die Abbuchung hat nicht geklappt",
      paragraphs: [
        `Für ${aboName(contract, data)} konnten wir${amount ? ` ${amount}` : ""}${num(data.cycle) ? ` für Lieferung ${String(data.cycle)}` : ""} nicht abbuchen.`,
        data.final === true
          ? "Wir haben es mehrmals versucht. Dein Abo ruht jetzt, bis die Zahlung geklärt ist. Bitte prüfe deine Zahlungsart oder melde dich bei uns."
          : `Wir versuchen es am ${day(retry)} noch einmal. Bitte prüfe bis dahin, ob deine Zahlungsart stimmt und gedeckt ist.`,
      ],
      footer: true,
    };
  },

  subscription_chargeback: ({ data, contract }) => {
    const amount = price(data.amount);
    return {
      subject: "Deine Zahlung wurde zurückgebucht",
      heading: "Zahlung zurückgebucht",
      paragraphs: [
        `Die Zahlung${amount ? ` über ${amount}` : ""}${num(data.cycle) ? ` für Lieferung ${String(data.cycle)}` : ""} zu ${aboName(contract, data)} wurde zurückgebucht.`,
        "Dein Abo ist deshalb pausiert. Bitte melde dich bei uns, damit wir es gemeinsam klären können.",
      ],
      footer: true,
    };
  },

  subscription_ended: ({ data, contract }) => ({
    subject: "Dein Abo ist beendet",
    heading: "Dein Abo ist beendet",
    paragraphs: [
      `${cap(aboName(contract, data))} ist beendet. Danach buchen wir nichts mehr ab.`,
      "Danke, dass du dabei warst. Du kannst jederzeit wieder ein neues Abo abschließen.",
    ],
  }),

  subscription_migrated: ({ data, contract, shop }) => {
    const from = date(data.billingFrom);
    return {
      subject: "Dein Abo ist in unseren neuen Shop umgezogen",
      heading: "Für dich ändert sich nichts",
      paragraphs: [
        `${cap(aboName(contract, data))} ist in unseren neuen Shop umgezogen. Preis, Zahlungsart und Termine bleiben, wie sie sind.`,
        from ? `Ab dem ${day(from)} rechnen wir über den neuen Shop ab.` : "",
        `Dein Abo verwaltest du ab jetzt unter ${portal(shop)}.`,
      ].filter(Boolean),
      button: { label: "Zu meinem Abo", url: portal(shop) },
      footer: true,
    };
  },

  subscription_changed: ({ data, contract }) => ({
    subject: "Dein Abo wurde geändert",
    heading: "Dein Abo wurde geändert",
    paragraphs: [
      `An ${aboName(contract, data)} hat sich etwas geändert${str(data.change) ? `: ${str(data.change)}` : "."}`,
      "Passt etwas nicht? Dann melde dich bitte bei uns.",
    ],
    footer: true,
  }),

  subscription_paused: ({ data, contract }) => {
    const until = date(data.until);
    const left = num(data.left);
    return {
      subject: "Deine Lieferung ist pausiert",
      heading: "Pause eingelegt",
      paragraphs: [
        `${cap(aboName(contract, data))} ist pausiert. Deine nächste Box kommt zum ${day(until)}.`,
        ...(left !== null
          ? [
              left === 0
                ? "In diesem Jahr kannst du nicht mehr pausieren."
                : `In diesem Jahr kannst du noch ${left}-mal pausieren.`,
            ]
          : []),
      ],
      footer: true,
    };
  },

  subscription_portal_link: ({ data, shop, now }) => {
    const token = str(data.token);
    const expires = date(data.expiresAt);
    if (!token) return { skip: "Kein Anmeldelink" };
    if (expires && expires <= now) return { skip: "Anmeldelink abgelaufen" };
    const url = `${portal(shop)}/anmelden?t=${encodeURIComponent(token)}`;
    return {
      subject: "Dein Link zu „Mein Abo“",
      heading: "Hier ist dein Anmeldelink",
      paragraphs: [
        "Mit dem Knopf meldest du dich bei deinem Abo an. Der Link gilt 30 Minuten und nur einmal.",
        "Du hast keinen Link angefordert? Dann kannst du diese Mail einfach ignorieren.",
      ],
      button: { label: "Zu meinem Abo", url },
    };
  },

  cancellation_confirmation: ({ data }) => {
    const received = date(data.receivedAt);
    const ends = num(data.endsAfterDelivery);
    const rows: [string, string][] = [
      ["Eingegangen am", received ? at(received) : "–"],
      ["Name", str(data.name) ?? "–"],
      ["Abo-Nummer", str(data.contract) ?? "–"],
      [
        "Art",
        data.kind === "extraordinary" ? "außerordentliche Kündigung" : "ordentliche Kündigung",
      ],
    ];
    return {
      subject: "Deine Kündigung ist eingegangen",
      heading: "Kündigung eingegangen",
      paragraphs: [
        `Wir haben deine Kündigung${received ? ` am ${at(received)}` : ""} erhalten. Diese Mail ist deine Eingangsbestätigung.`,
        data.applied === true
          ? ends
            ? `Dein Abo ist gekündigt und endet nach der ${ends}. Lieferung. Danach buchen wir nichts mehr ab.`
            : "Dein Abo ist gekündigt. Wir buchen nichts mehr ab."
          : "Wir prüfen deine Kündigung und melden uns bei dir, sobald sie bearbeitet ist.",
      ],
      rows,
    };
  },

  cancellation_decided: ({ data }) => {
    const received = date(data.receivedAt);
    const ends = num(data.endsAfterDelivery);
    const accepted = data.decision === "accepted";
    return {
      subject: accepted ? "Deine Kündigung ist bestätigt" : "Zu deiner Kündigung",
      heading: accepted ? "Kündigung bestätigt" : "Deine Kündigung",
      paragraphs: [
        `Wir haben deine Kündigung${received ? ` vom ${at(received)}` : ""} bearbeitet.`,
        accepted
          ? ends
            ? `Dein Abo endet nach der ${ends}. Lieferung. Danach buchen wir nichts mehr ab.`
            : "Dein Abo ist beendet. Wir buchen nichts mehr ab."
          : "Wir konnten die Kündigung leider nicht so übernehmen.",
        ...(str(data.note) ? [`Unsere Anmerkung: ${str(data.note)}`] : []),
      ],
    };
  },

  cool_vouchers: ({ data, shop }) => {
    const codes = Array.isArray(data.codes) ? data.codes.filter((c) => typeof c === "string") : [];
    if (codes.length === 0) return { skip: "Keine Codes" };
    const amount = price(data.amount);
    const expires = date(data.expiresAt);
    return {
      subject: codes.length === 1 ? "Dein Gutschein-Code" : `Deine ${codes.length} Gutschein-Codes`,
      heading: "Deine Gutscheine",
      paragraphs: [
        `Danke für deine Bestellung${str(data.orderName) ? ` ${str(data.orderName)}` : ""}! Für jede Box bekommst du einen Code${amount ? ` über ${amount}` : ""}.`,
        `Löse die Codes bei einer Bestellung der Cool Boxen im Shop ein, je Bestellung einen. Sie gelten nur für dich${expires ? ` und bis zum ${day(expires)}` : ""}.`,
      ],
      rows: (codes as string[]).map((c, i): [string, string] => [`Code ${i + 1}`, c]),
      button: { label: "Zum Shop", url: shop.url },
    };
  },
};

/* ---------- Interne Mails ---------- */

function reconcileAlert({ data }: RenderInput): Body {
  const summary = Array.isArray(data.summary)
    ? (data.summary as { label?: string; count?: number }[])
    : [];
  const findings = Array.isArray(data.findings)
    ? (data.findings as { abo?: number; lieferung?: number | null; art?: string; text?: string }[])
    : [];
  return {
    subject: `Abgleich ${str(data.day) ?? ""}: ${num(data.total) ?? 0} Meldung(en)`.trim(),
    heading: "Täglicher Abgleich",
    paragraphs: [
      str(data.error)
        ? `Der Abgleich konnte nicht vollständig laufen: ${str(data.error)}`
        : `Der Abgleich hat ${num(data.total) ?? 0} Meldung(en) gefunden. Er ändert nichts; bitte prüfen und von Hand korrigieren.`,
      ...findings
        .slice(0, 50)
        .map(
          (f) =>
            `Abo ${f.abo ?? "?"}${f.lieferung ? `, Lieferung ${f.lieferung}` : ""} – ${f.art ?? ""}: ${f.text ?? ""}`,
        ),
      "Alle Meldungen stehen in der App unter „Abgleich“.",
    ],
    rows: summary.map((s): [string, string] => [s.label ?? "?", String(s.count ?? 0)]),
  };
}

function cancellationNotification({ data }: RenderInput): Body {
  const received = date(data.receivedAt);
  return {
    subject: `Kündigung eingegangen${str(data.contract) ? ` (Abo ${str(data.contract)})` : ""}`,
    heading: "Neue Kündigung",
    paragraphs: [
      data.applied === true
        ? "Die Kündigung wurde automatisch übernommen."
        : "Die Kündigung muss geprüft werden: in der App unter „Abos → Kündigungen prüfen“.",
    ],
    rows: [
      ["Eingegangen am", received ? at(received) : "–"],
      ["Über", str(data.via) ?? "–"],
      ["Name", str(data.name) ?? "–"],
      ["E-Mail", str(data.email) ?? "–"],
      ["Abo-Nummer", str(data.contract) ?? "–"],
      ["Art", data.kind === "extraordinary" ? "außerordentlich" : "ordentlich"],
      ["Grund", str(data.reason) ?? "–"],
      ...(num(data.endsAfterDelivery)
        ? ([["Endet nach Lieferung", String(data.endsAfterDelivery)]] as [string, string][])
        : []),
    ],
  };
}

function dataRequest({ data }: RenderInput): Body {
  const customer = (data.customer ?? {}) as { id?: string | null; email?: string | null };
  return {
    subject: "DSGVO-Auskunft angefordert",
    heading: "Auskunftsanfrage eines Kunden",
    paragraphs: [
      "Shopify hat eine Datenauskunft angefordert. Im Anhang steht, was die Abo-App zu diesem Kunden speichert. Bitte beantworte die Anfrage gegenüber dem Kunden.",
    ],
    rows: [
      ["Kunde (Shopify)", customer.id ?? "–"],
      ["E-Mail", customer.email ?? "–"],
    ],
  };
}

const INTERNAL: Record<string, Builder> = {
  reconcile_alert: reconcileAlert,
  cancellation_notification: cancellationNotification,
  customer_data_request: dataRequest,
};

/* ---------- HTML und Text ---------- */

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function footerLines(shop: MailShop): string[] {
  return [
    `Dein Abo verwalten (pausieren, Adresse ändern): ${portal(shop)}`,
    `Kündigen geht jederzeit auch ohne Anmeldung: ${portal(shop)}/kuendigungsbutton`,
  ];
}

function layout(body: Body, shop: MailShop): Pick<Mail, "html" | "text"> {
  const e = escapeHtml;
  const footer = body.footer ? footerLines(shop) : [];
  const html = `<!doctype html>
<html lang="de"><body style="margin:0;padding:24px;background:#f7f8fa;font-family:system-ui,-apple-system,sans-serif;color:#1f2430">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:32px">
<h1 style="margin:0 0 16px;font-size:20px">${e(body.heading)}</h1>
${body.paragraphs.map((p) => `<p style="margin:0 0 16px;line-height:1.5">${e(p)}</p>`).join("\n")}
${
  body.rows?.length
    ? `<table style="border-collapse:collapse;margin:0 0 16px;width:100%">${body.rows
        .map(
          ([k, v]) =>
            `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;vertical-align:top">${e(k)}</td><td style="padding:6px 0;font-weight:600">${e(v)}</td></tr>`,
        )
        .join("")}</table>`
    : ""
}
${
  body.button
    ? `<p style="margin:8px 0 24px"><a href="${e(body.button.url)}" style="display:inline-block;background:#0f8a5f;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600">${e(body.button.label)}</a></p>`
    : ""
}
${footer.length ? `<p style="margin:16px 0 0;line-height:1.5;color:#6b7280;font-size:13px">${footer.map(e).join("<br>")}</p>` : ""}
</div>
<p style="max-width:520px;margin:12px auto 0;color:#9ca3af;font-size:12px;text-align:center">${e(shop.name)} · ${e(shop.url)}</p>
</body></html>`;
  const text = [
    body.heading,
    "",
    ...body.paragraphs.flatMap((p) => [p, ""]),
    ...(body.rows?.length ? [...body.rows.map(([k, v]) => `${k}: ${v}`), ""] : []),
    ...(body.button ? [`${body.button.label}: ${body.button.url}`, ""] : []),
    ...(footer.length ? [...footer, ""] : []),
    `${shop.name} · ${shop.url}`,
  ].join("\n");
  return { html, text };
}

/* ---------- Einstieg ---------- */

export function renderMail(input: RenderInput): Rendered {
  const internal = (INTERNAL_MAILS as readonly string[]).includes(input.template);
  const builder = internal ? INTERNAL[input.template] : CUSTOMER[input.template];
  if (!builder) return { skip: `Keine Vorlage für „${input.template}“` };
  if (!input.recipient.trim()) return { skip: "Keine Empfängeradresse" };
  const maxAge = MAX_AGE_DAYS[input.template] ?? DEFAULT_MAX_AGE_DAYS;
  if (input.now.getTime() - input.createdAt.getTime() > maxAge * DAY)
    return { skip: `Älter als ${maxAge} Tage, nicht mehr verschickt` };

  const body = builder(input);
  if ("skip" in body) return body;
  const custom = !internal && isMailTemplateKey(input.template) ? input.custom : null;
  const parts = applyMailTemplate(body, custom, values(input));
  const out: Body = { ...body, ...parts };
  const { html, text } = layout(out, input.shop);
  const attachments =
    input.template === "customer_data_request"
      ? [
          {
            filename: "auskunft.json",
            content: JSON.stringify(input.data.report ?? {}, null, 2),
            contentType: "application/json",
          },
        ]
      : undefined;
  return { subject: out.subject, html, text, attachments, internal };
}
