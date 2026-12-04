/*
 * Quelle: wawisys packages/db/src/mail-template-rules.test.ts (Stand 03.12.2026), kopiert am 04.12.2026.
 * Änderungen gegenüber dem Original stehen als „Abo-App:“-Kommentar im Code.
 */
import { describe, expect, it } from "vitest";
import {
  applyMailTemplate,
  checkMailTemplate,
  fillPlaceholders,
  type MailTemplateText,
} from "./mail-template-rules.js";

const empty: MailTemplateText = { subject: "", heading: "", intro: "", outro: "" };
const base = {
  subject: "Dein Abo bei Ursalz: nächste Lieferung am 03.11.2026",
  heading: "Bald geht deine nächste Lieferung raus",
  paragraphs: ["Am 03.11.2026 ist die nächste Lieferung fällig.", "Kündigen: …"],
};
const values = { kunde: "Erika", shop: "Ursalz", datum: "03.11.2026" };

describe("Mailvorlagen", () => {
  it("Platzhalter: bekannte ersetzen, fehlende Werte leer, unbekannte stehen lassen", () => {
    expect(fillPlaceholders("Hallo {kunde}, {betrag} von {shop}", values)).toBe(
      "Hallo Erika, von Ursalz",
    );
    expect(fillPlaceholders("{quatsch}", values)).toBe("{quatsch}");
  });

  it("ohne Vorlage oder mit leerer Vorlage bleibt der Standard", () => {
    expect(applyMailTemplate(base, null, values)).toEqual(base);
    expect(applyMailTemplate(base, empty, values)).toEqual(base);
  });

  it("eigener Betreff, Überschrift und Absätze um den festen Standardtext", () => {
    const mail = applyMailTemplate(
      base,
      {
        subject: "{kunde}, dein Salz kommt am {datum}",
        heading: "Hallo {kunde}!",
        intro: "Schön, dass du dabei bist.",
        outro: "Liebe Grüße aus den Bergen\nDein Team von {shop}",
      },
      values,
    );
    expect(mail.subject).toBe("Erika, dein Salz kommt am 03.11.2026");
    expect(mail.heading).toBe("Hallo Erika!");
    expect(mail.paragraphs).toEqual([
      "Schön, dass du dabei bist.",
      ...base.paragraphs,
      "Liebe Grüße aus den Bergen\nDein Team von Ursalz",
    ]);
  });

  it("Betreff, der leer wird, fällt auf den Standard zurück", () => {
    expect(applyMailTemplate(base, { ...empty, subject: "{betrag}" }, values).subject).toBe(
      base.subject,
    );
  });

  it("Prüfung mit deutschen Meldungen", () => {
    expect(checkMailTemplate({ ...empty, subject: "Hallo {kunde}" })).toBeNull();
    expect(checkMailTemplate({ ...empty, intro: "Hallo {vorname}" })).toMatch(
      /unbekannter Platzhalter \{vorname\}/,
    );
    expect(checkMailTemplate({ ...empty, subject: "x".repeat(151) })).toMatch(/150 Zeichen/);
    expect(checkMailTemplate({ ...empty, heading: "zwei\nZeilen" })).toMatch(/einer Zeile/);
  });
});
