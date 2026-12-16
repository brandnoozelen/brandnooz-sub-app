/*
 * Quelle: wawisys packages/db/src/mail-template-rules.ts (Stand 03.12.2026), kopiert am 04.12.2026.
 * Änderungen gegenüber dem Original stehen als „Abo-App:“-Kommentar im Code.
 */
/*
 * Mailvorlagen (Sprint S9, Schritt 2): Händler passen Betreff, Überschrift und je einen eigenen
 * Text am Anfang und am Ende einer Abo-Mail an. Was rechtlich und fachlich nötig ist – Beträge,
 * Positionen, Termine, SEPA-Vorabankündigung, Kündigungshinweis, Zahlungslinks – bleibt fest und
 * kommt weiter aus dem Code. Platzhalter in geschweiften Klammern, z. B. {kunde}. Leere Felder =
 * Standard. Reine Funktionen; gespeichert in mail_templates, angewendet in subscription-mail.ts.
 */

export const MAIL_TEMPLATES = {
  // Abo-App: Willkommen nach dem Abschluss im Checkout (statt nach dem Anlegen im Admin)
  subscription_welcome: {
    label: "Willkommen",
    when: "Direkt nach dem Abschluss eines Abos im Checkout – mit dem Termin der nächsten Abbuchung.",
  },
  // Abo-App: Umzug aus der Altplattform (A9) – Zahlungsart bleibt, Mail bei der Aktivierung der Kohorte
  subscription_migrated: {
    label: "Abo umgezogen",
    when: "Bei der Aktivierung einer Kohorte im Umzug – „für dich ändert sich nichts“, mit Link zum Kundenportal.",
  },
  subscription_reminder: {
    label: "Erinnerung vor der Lieferung",
    when: "Ein paar Tage vor jeder Lieferung; bei Abbuchung zugleich die SEPA-Vorabankündigung.",
  },
  subscription_renewal: {
    label: "Lieferung bezahlt",
    when: "Wenn die Abbuchung für eine Lieferung geklappt hat und versendet wird.",
  },
  subscription_invoice: {
    label: "Rechnung zur Lieferung",
    when: "Bei Abos per Rechnung zu jeder Lieferung, mit Bankverbindung bzw. Zahlungslink.",
  },
  subscription_invoice_reminder: {
    label: "Zahlungserinnerung",
    when: "Wenn eine Rechnung zu einer Abo-Lieferung noch offen ist.",
  },
  subscription_payment_failed: {
    label: "Zahlung hat nicht geklappt",
    when: "Wenn eine Abbuchung fehlschlägt – vor dem nächsten Versuch und nach dem letzten.",
  },
  subscription_skipped: {
    label: "Lieferung fällt aus",
    when: "Wenn eine Lieferung nicht verschickt werden kann, z. B. weil Bestand fehlt.",
  },
  subscription_changed: {
    label: "Abo geändert",
    when: "Nach jeder Änderung am Abo – durch den Kunden oder durch dich.",
  },
  subscription_price_notice: {
    label: "Neuer Preis",
    when: "Mindestens vier Wochen vor der ersten teureren Lieferung, mit Kündigungsrecht.",
  },
  subscription_prepaid_ending: {
    label: "Prepaid endet bald",
    when: "Vor der letzten im Voraus bezahlten Lieferung.",
  },
  subscription_gift: {
    label: "Geschenk-Abo an den Beschenkten",
    when: "An die beschenkte Person, wenn ein Geschenk-Abo abgeschlossen wurde – ohne Preise.",
  },
  subscription_ended: {
    label: "Abo beendet",
    when: "Wenn ein Abo endet, z. B. nach der letzten Lieferung oder nach einer Kündigung.",
  },
  subscription_portal_link: {
    label: "Anmeldelink Kundenportal",
    when: "Wenn ein Kunde unter „Mein Abo“ einen Anmeldelink anfordert.",
  },
  // Abo-App: Kündigungsbestätigung (§ 312k BGB) und Pause aus dem Kundenportal (A6)
  cancellation_confirmation: {
    label: "Kündigung eingegangen",
    when: "Sofort nach einer Kündigung im Portal oder über den Kündigungsbutton – mit Datum und Uhrzeit des Eingangs.",
  },
  subscription_paused: {
    label: "Lieferung pausiert",
    when: "Wenn ein Kunde im Portal pausiert – mit dem Termin der nächsten Box.",
  },
  // Abo-App: Rücklastschrift (A5) und Entscheidung über eine Kündigung, die Brandnooz prüfen musste (A7)
  subscription_chargeback: {
    label: "Rücklastschrift",
    when: "Wenn eine Zahlung zurückgebucht wurde (Rücklastschrift, Chargeback) – das Abo ist pausiert.",
  },
  cancellation_decided: {
    label: "Kündigung entschieden",
    when: "Wenn du eine Kündigung aus dem Kündigungsbutton im Admin übernimmst oder ablehnst.",
  },
  // Abo-App: Cool-Gutscheine nach dem Kauf eines Cool-Pakets (A8)
  cool_vouchers: {
    label: "Cool-Gutscheine",
    when: "Nach dem Kauf eines Cool-Pakets – mit allen Codes, Ablaufdatum und wie man sie einlöst.",
  },
} as const;

export type MailTemplateKey = keyof typeof MAIL_TEMPLATES;

export const isMailTemplateKey = (key: string): key is MailTemplateKey =>
  Object.hasOwn(MAIL_TEMPLATES, key);

/** Bewertungsmails (Phase R2) – gleiche Vorlagen-Technik, eigene Liste unter Bewertungen */
export const REVIEW_MAIL_TEMPLATES = {
  review_request: {
    label: "Bitte um Bewertung",
    when: "Einige Tage nach dem Versand – nur an Kunden, die in der Kasse das Häkchen gesetzt haben.",
  },
  review_reminder: {
    label: "Erinnerung an die Bewertung",
    when: "Einmal, wenn auf die Bitte noch keine Bewertung kam.",
  },
  review_confirm: {
    label: "Bewertung bestätigen",
    when: "Nach einer Bewertung über die Produktseite – mit Link zum Bestätigen.",
  },
  review_reply: {
    label: "Antwort auf eine Bewertung",
    when: "Wenn du öffentlich auf eine Bewertung antwortest und „Per Mail benachrichtigen“ gewählt ist.",
  },
} as const;

export type ReviewMailKey = keyof typeof REVIEW_MAIL_TEMPLATES;

export const isReviewMailKey = (key: string): key is ReviewMailKey =>
  Object.hasOwn(REVIEW_MAIL_TEMPLATES, key);

/** Jede Mail mit bearbeitbarer Vorlage (Abo- und Bewertungsmails) */
export type AnyMailKey = MailTemplateKey | ReviewMailKey;

export const MAIL_PLACEHOLDERS = {
  kunde: "Name des Kunden (beim Geschenk: der beschenkten Person)",
  shop: "Name deines Shops",
  abo: "Name des Abo-Plans, z. B. „Alle 4 Wochen“",
  abo_nummer: "Nummer des Abos",
  lieferung: "Nummer der Lieferung",
  datum: "Termin der Lieferung bzw. der nächsten Lieferung",
  betrag: "Betrag der Lieferung mit Versand",
  bestellnummer: "Nummer der Bestellung zur Lieferung",
  artikel: "Bewertete bzw. zu bewertende Artikel, z. B. „Schal und Mütze“",
} as const;

export type MailPlaceholder = keyof typeof MAIL_PLACEHOLDERS;
export type MailValues = Partial<Record<MailPlaceholder, string>>;

/** Platzhalter, die eine Mail kennt (die Vorschau im Editor bietet nur diese an) */
export function placeholdersFor(key: AnyMailKey): MailPlaceholder[] {
  if (key === "subscription_portal_link") return ["shop"];
  if (key === "review_confirm" || key === "review_reply") return ["kunde", "shop", "artikel"];
  if (key === "review_request" || key === "review_reminder")
    return ["kunde", "shop", "bestellnummer", "artikel"];
  return (Object.keys(MAIL_PLACEHOLDERS) as MailPlaceholder[]).filter((p) => p !== "artikel");
}

export const MAIL_TEMPLATE_LIMITS = { subject: 150, heading: 100, text: 2000 } as const;

export interface MailTemplateText {
  /** Leer = Standard */
  subject: string;
  heading: string;
  /** Eigener Absatz vor dem Standardtext */
  intro: string;
  /** Eigener Absatz nach dem Standardtext (nach Kündigungshinweis, vor Positionen und Link) */
  outro: string;
}

const PLACEHOLDER = /\{([a-z_]+)\}/g;

/** Platzhalter ersetzen; ohne Wert (in dieser Mail nicht bekannt) bleibt nichts stehen */
export function fillPlaceholders(text: string, values: MailValues): string {
  return text
    .replace(PLACEHOLDER, (all, name: string) =>
      Object.hasOwn(MAIL_PLACEHOLDERS, name) ? (values[name as MailPlaceholder] ?? "") : all,
    )
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** Eingaben prüfen – deutsche Meldung oder null */
export function checkMailTemplate(t: MailTemplateText): string | null {
  const fields: [keyof MailTemplateText, string, number][] = [
    ["subject", "Betreff", MAIL_TEMPLATE_LIMITS.subject],
    ["heading", "Überschrift", MAIL_TEMPLATE_LIMITS.heading],
    ["intro", "Text am Anfang", MAIL_TEMPLATE_LIMITS.text],
    ["outro", "Text am Ende", MAIL_TEMPLATE_LIMITS.text],
  ];
  for (const [key, label, max] of fields) {
    const value = t[key];
    if (value.length > max) return `${label}: höchstens ${max} Zeichen.`;
    if ((key === "subject" || key === "heading") && /[\r\n]/.test(value))
      return `${label}: bitte in einer Zeile.`;
    for (const [, name] of value.matchAll(PLACEHOLDER)) {
      if (!Object.hasOwn(MAIL_PLACEHOLDERS, name!))
        return `${label}: unbekannter Platzhalter {${name}}. Möglich: ${Object.keys(
          MAIL_PLACEHOLDERS,
        )
          .map((p) => `{${p}}`)
          .join(", ")}.`;
    }
  }
  return null;
}

export interface MailParts {
  subject: string;
  heading: string;
  paragraphs: string[];
}

/**
 * Vorlage auf eine fertige Standard-Mail anwenden: eigener Betreff und eigene Überschrift ersetzen
 * die Standardtexte, eigene Absätze kommen vor bzw. hinter den Standardtext. Ein leer gefüllter
 * Betreff (nur unbekannte Platzhalter) fällt auf den Standard zurück.
 */
export function applyMailTemplate(
  base: MailParts,
  template: MailTemplateText | null,
  values: MailValues,
): MailParts {
  if (!template) return base;
  const own = (text: string) => (text.trim() ? fillPlaceholders(text, values) : "");
  return {
    subject: own(template.subject) || base.subject,
    heading: own(template.heading) || base.heading,
    paragraphs: [own(template.intro), ...base.paragraphs, own(template.outro)].filter(Boolean),
  };
}
