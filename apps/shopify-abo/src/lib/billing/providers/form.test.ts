import { describe, expect, it } from "vitest";
import { parseProviderForm, parseSepaLeadDays } from "./form";

const get = (values: Record<string, string>) => (name: string) => values[name] ?? "";

describe("Formular Zahlungsanbieter", () => {
  it("leeres Geheimnis behält den gespeicherten Wert, andere Felder werden übernommen", () => {
    const r = parseProviderForm(
      "gocardless",
      get({ accessToken: "", webhookSecret: "neu", sandbox: "1" }),
      { accessToken: "alt", webhookSecret: "alt" },
    );
    expect(r).toEqual({
      ok: true,
      data: { sandbox: true, credentials: { accessToken: "alt", webhookSecret: "neu" } },
    });
  });

  it("fehlende Angaben mit deutschen Meldungen", () => {
    expect(parseProviderForm("gocardless", get({}), null)).toEqual({
      ok: false,
      fieldErrors: { accessToken: "Access Token fehlt", webhookSecret: "Webhook-Secret fehlt" },
    });
    expect(
      parseProviderForm(
        "adyen",
        get({ apiKey: "k", merchantAccount: "M", hmacKey: "zz", sandbox: "" }),
        null,
      ),
    ).toEqual({
      ok: false,
      fieldErrors: {
        hmacKey: "HMAC-Schlüssel ist eine Hex-Zeichenkette",
        livePrefix: "Für Live ist das Präfix der Live-URL nötig.",
      },
    });
  });

  it("SEPA-Vorlauf 2 bis 14 Tage", () => {
    expect(parseSepaLeadDays("6")).toEqual({ ok: true, data: 6 });
    expect(parseSepaLeadDays("1")).toMatchObject({ ok: false });
    expect(parseSepaLeadDays("")).toEqual({
      ok: false,
      fieldErrors: { sepaLeadDays: "Bitte eine Zahl angeben." },
    });
  });
});
