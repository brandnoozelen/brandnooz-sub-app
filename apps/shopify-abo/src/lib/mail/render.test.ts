import { describe, expect, it } from "vitest";
import { renderMail, type RenderInput } from "./render";

const NOW = new Date("2026-12-16T10:00:00Z");
const shop = { name: "brandnooz", url: "https://www.brandnooz.de" };
const contract = {
  number: 42,
  planName: "Monatlich",
  nextBillingAt: new Date("2026-12-28T05:00:00Z"),
  giftInfo: null,
};

function input(over: Partial<RenderInput>): RenderInput {
  return {
    template: "subscription_welcome",
    data: {},
    recipient: "kunde@brandnooz.de",
    createdAt: NOW,
    contract,
    shop,
    custom: null,
    now: NOW,
    ...over,
  };
}

function ok(r: ReturnType<typeof renderMail>) {
  if ("skip" in r) throw new Error(`übersprungen: ${r.skip}`);
  return r;
}

describe("renderMail", () => {
  it("Willkommen mit Termin, Abo und Fußzeile zum Portal und Kündigungsbutton", () => {
    const r = ok(
      renderMail(input({ data: { number: 42, nextBillingAt: "2026-12-28T05:00:00Z" } })),
    );
    expect(r.subject).toBe("Willkommen – dein Abo läuft");
    expect(r.text).toContain("Dein Abo „Monatlich“ (Nr. 42) ist angelegt.");
    expect(r.text).toContain("am 28. Dezember 2026");
    expect(r.text).toContain("https://www.brandnooz.de/apps/abo/kuendigungsbutton");
    expect(r.internal).toBe(false);
  });

  it("Erinnerung nennt Termin und Betrag (SEPA-Vorabankündigung)", () => {
    const r = ok(
      renderMail(
        input({
          template: "subscription_reminder",
          data: { cycle: 2, amount: 1999, dueAt: "2026-12-21T05:00:00Z" },
        }),
      ),
    );
    expect(r.subject).toBe("Deine nächste Lieferung am 21. Dezember 2026");
    expect(r.text).toContain("Abbuchung am: 21. Dezember 2026");
    expect(r.text).toMatch(/Betrag: 19,99\s€/);
  });

  it("überspringt Erinnerungen nach dem Termin und zu alte Mails", () => {
    expect(
      renderMail(
        input({ template: "subscription_reminder", data: { dueAt: "2026-12-15T05:00:00Z" } }),
      ),
    ).toEqual({ skip: "Termin schon vorbei" });
    expect(renderMail(input({ createdAt: new Date("2026-12-01T10:00:00Z") }))).toEqual({
      skip: "Älter als 7 Tage, nicht mehr verschickt",
    });
  });

  it("Anmeldelink zeigt auf das Portal im Onlineshop, abgelaufen wird übersprungen", () => {
    const r = ok(
      renderMail(
        input({
          template: "subscription_portal_link",
          contract: null,
          data: { token: "a b", expiresAt: "2026-12-16T10:30:00Z" },
        }),
      ),
    );
    expect(r.html).toContain('href="https://www.brandnooz.de/apps/abo/anmelden?t=a%20b"');
    expect(
      renderMail(
        input({
          template: "subscription_portal_link",
          data: { token: "x", expiresAt: "2026-12-16T09:59:00Z" },
        }),
      ),
    ).toEqual({ skip: "Anmeldelink abgelaufen" });
  });

  it("Kündigungsbestätigung mit Eingang (Datum und Uhrzeit), Art und Ende", () => {
    const r = ok(
      renderMail(
        input({
          template: "cancellation_confirmation",
          data: {
            name: "Max Muster",
            contract: "42",
            kind: "ordinary",
            receivedAt: "2026-12-16T13:03:00Z",
            applied: true,
            endsAfterDelivery: 3,
          },
        }),
      ),
    );
    expect(r.text).toContain("Eingegangen am: 16. Dezember 2026 um 14:03 Uhr");
    expect(r.text).toContain("Art: ordentliche Kündigung");
    expect(r.text).toContain("endet nach der 3. Lieferung");
  });

  it("eigene Texte des Shops ersetzen Betreff und Überschrift, Platzhalter werden gefüllt", () => {
    const r = ok(
      renderMail(
        input({
          data: { number: 42 },
          custom: {
            subject: "Hallo von {shop}, Abo {abo_nummer}",
            heading: "",
            intro: "Danke für {abo}!",
            outro: "",
          },
        }),
      ),
    );
    expect(r.subject).toBe("Hallo von brandnooz, Abo 42");
    expect(r.text.startsWith("Schön, dass du dabei bist!\n\nDanke für Monatlich!")).toBe(true);
  });

  it("maskiert HTML aus Daten und eigenen Texten", () => {
    const r = ok(
      renderMail(
        input({
          template: "subscription_changed",
          data: { change: '<script>alert("x")</script>' },
        }),
      ),
    );
    expect(r.html).not.toContain("<script>");
    expect(r.html).toContain("&lt;script&gt;");
  });

  it("interne Abgleich-Mail ohne eigene Texte, mit Zusammenfassung", () => {
    const r = ok(
      renderMail(
        input({
          template: "reconcile_alert",
          contract: null,
          recipient: "team@brandnooz.de",
          custom: { subject: "darf nicht greifen", heading: "", intro: "", outro: "" },
          data: {
            day: "2026-12-16",
            total: 2,
            summary: [{ label: "Termin weicht ab", count: 2 }],
            findings: [{ abo: 42, lieferung: 3, art: "Termin weicht ab", text: "App 21.12." }],
          },
        }),
      ),
    );
    expect(r.subject).toBe("Abgleich 2026-12-16: 2 Meldung(en)");
    expect(r.text).toContain("Termin weicht ab: 2");
    expect(r.text).toContain("Abo 42, Lieferung 3 – Termin weicht ab: App 21.12.");
    expect(r.internal).toBe(true);
  });

  it("DSGVO-Auskunft hängt den Bericht als JSON an", () => {
    const r = ok(
      renderMail(
        input({
          template: "customer_data_request",
          contract: null,
          data: { customer: { id: "gid://shopify/Customer/1", email: "a@b.de" }, report: { x: 1 } },
        }),
      ),
    );
    expect(r.attachments?.[0]).toMatchObject({ filename: "auskunft.json" });
    expect(JSON.parse(r.attachments![0]!.content)).toEqual({ x: 1 });
  });

  it("Cool-Gutscheine mit allen Codes", () => {
    const r = ok(
      renderMail(
        input({
          template: "cool_vouchers",
          contract: null,
          data: {
            orderName: "#1003",
            codes: ["COOL-AAAA-BBBB", "COOL-CCCC-DDDD"],
            amount: 1000,
            expiresAt: "2029-12-16T00:00:00Z",
          },
        }),
      ),
    );
    expect(r.subject).toBe("Deine 2 Gutschein-Codes");
    expect(r.text).toContain("Code 2: COOL-CCCC-DDDD");
    expect(r.text).toMatch(/über 10,00\s€/);
  });

  it("unbekannte Vorlage und leere Adresse werden übersprungen", () => {
    expect(renderMail(input({ template: "gibt_es_nicht" }))).toEqual({
      skip: "Keine Vorlage für „gibt_es_nicht“",
    });
    expect(renderMail(input({ recipient: " " }))).toEqual({ skip: "Keine Empfängeradresse" });
  });
});
