import {
  CUSTOMER_ACTIONS,
  cancelCheck,
  formatDeliveryDate,
  nextDelivery,
  pauseCheck,
  type CustomerAction,
} from "@bnz-abo/core";
import type { CancelChoice, PortalContract } from "@bnz-abo/db";
import { html, page, type Html } from "./html";
import { COUNTRIES, type Address } from "./shopify-sync";

/*
 * Seiten des Kundenportals. Alles in Du-Form, kurz, mobil zuerst. Jedes Formular trägt das
 * Formular-Token (_t) und – bei Anmeldung per Link – die Sitzung (s), weil Cookies durch den
 * App-Proxy nicht ankommen.
 */

export interface ViewContext {
  /** Pfad beim Kunden, z. B. /apps/abo */
  prefix: string;
  /** Sitzung aus dem Anmeldelink; null bei Shopify-Konto oder ohne Anmeldung */
  session: string | null;
  token: string;
}

export const link = (
  ctx: Pick<ViewContext, "prefix" | "session">,
  path: string,
  params: Record<string, string | number | null | undefined> = {},
) => {
  const q = new URLSearchParams();
  if (ctx.session) q.set("s", ctx.session);
  for (const [k, v] of Object.entries(params))
    if (v !== null && v !== undefined) q.set(k, String(v));
  const query = q.toString();
  return `${ctx.prefix}${path ? `/${path}` : ""}${query ? `?${query}` : ""}`;
};

const hidden = (ctx: ViewContext, fields: Record<string, string | number> = {}) =>
  html`<input type="hidden" name="_t" value="${ctx.token}" />${
      ctx.session ? html`<input type="hidden" name="s" value="${ctx.session}" />` : null
    }${Object.entries(fields).map(
      ([k, v]) => html`<input type="hidden" name="${k}" value="${String(v)}" />`,
    )}`;

const STATUS: Record<string, [string, string]> = {
  active: ["Läuft", "ok"],
  paused: ["Pausiert", "warn"],
  cancelled: ["Gekündigt", "warn"],
  ended: ["Beendet", "off"],
  failed: ["Beendet – Zahlung fehlgeschlagen", "off"],
};

const PAYMENT: Record<string, string> = {
  shopify: "Zahlung über den Shop",
  adyen: "Kreditkarte",
  gocardless: "SEPA-Lastschrift",
  paypal_direct: "PayPal",
};

const dateTime = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Berlin",
});

const KUENDIGUNGSBUTTON = "kuendigungsbutton";

/** Was eine Kündigung jetzt bewirkt (Sätze als Werte, damit die Formatierung sie nicht umbricht) */
export function cancelEffect(
  c: PortalContract["contract"],
  endsAfterDelivery: number,
  charging: boolean,
) {
  const delivered = charging ? c.deliveries + 1 : c.deliveries;
  if (endsAfterDelivery <= delivered)
    return charging
      ? "Die Lieferung, die gerade abgebucht wird, kommt noch – danach endet dein Abo."
      : "Dein Abo endet sofort, es kommt keine weitere Lieferung.";
  const left = endsAfterDelivery - delivered;
  return `Dein Abo endet nach der ${endsAfterDelivery}. Lieferung – bis dahin ${
    left === 1 ? "kommt noch 1 Lieferung" : `kommen noch ${left} Lieferungen`
  } wie gewohnt.`;
}

/** Link zum Kündigungsbutton (§ 312k BGB) – auf jeder Seite, auch ohne Anmeldung */
const cancelButtonLink = (ctx: ViewContext) =>
  html`<p class="muted"><a href="${link(ctx, KUENDIGUNGSBUTTON)}">Verträge hier kündigen</a></p>`;

/* ---- Anmeldung ---- */

export function loginView(ctx: ViewContext, opts: { error?: string; email?: string } = {}) {
  return page({
    title: "Mein Abo",
    error: opts.error,
    body: html`<div class="card">
        <h2>Mit E-Mail-Link anmelden</h2>
        <p>
          Gib die E-Mail-Adresse deines Abos ein. Wir schicken dir einen Link, mit dem du dich ohne
          Passwort anmeldest.
        </p>
        <form method="post" action="${link(ctx, "anmelden")}">
          ${hidden(ctx)}
          <label for="abo-email">E-Mail-Adresse</label>
          <input
            id="abo-email"
            type="email"
            name="email"
            autocomplete="email"
            required
            value="${opts.email ?? ""}"
          />
          <div class="actions"><button class="primary" type="submit">Link schicken</button></div>
        </form>
      </div>
      <div class="card">
        <h2>Mit Kundenkonto anmelden</h2>
        <p>
          Du hast ein Kundenkonto im Shop? Dann melde dich dort an – deine Abos stehen danach hier.
        </p>
        <div class="actions">
          <a class="button" href="/account/login?return_url=${encodeURIComponent(ctx.prefix)}"
            >Zum Kundenkonto</a
          >
        </div>
      </div>
      ${cancelButtonLink(ctx)}`,
  });
}

export function linkSentView(ctx: ViewContext) {
  return page({
    title: "Schau in dein Postfach",
    body: html`<div class="card">
      <p>
        Wenn zu dieser Adresse ein Abo gehört, ist der Link unterwegs. Er gilt 30 Minuten und lässt
        sich einmal benutzen.
      </p>
      <p class="muted">
        Keine Mail da? Schau im Spam-Ordner nach oder fordere in ein paar Minuten einen neuen Link
        an.
      </p>
      <div class="actions"><a class="button" href="${link(ctx, "")}">Zurück</a></div>
    </div>`,
  });
}

/* ---- Übersicht ---- */

export interface ListInput {
  contracts: PortalContract[];
  settings: { customerActions: CustomerAction[]; pauseLimitPerYear: number; pauseNote: string };
  now: Date;
  notice?: string | null;
  error?: string | null;
}

function contractCard(ctx: ViewContext, found: PortalContract, input: ListInput): Html {
  const c = found.contract;
  const [label, tone] = STATUS[c.status] ?? [c.status, "off"];
  const running = c.status === "active" || c.status === "paused" || c.status === "cancelled";
  const pause = input.settings.customerActions.includes("pause")
    ? pauseCheck(c, input.settings, input.now)
    : null;
  const cancel = cancelCheck(c, found.charging);
  const canAddress =
    running &&
    c.shopifyContractGid !== null &&
    input.settings.customerActions.includes("changeAddress");
  const n = c.number;

  return html`<section class="card">
    <h2>Abo ${n} · ${c.terms.name} <span class="badge ${tone}">${label}</span></h2>
    <ul>
      ${found.lines.map((l) => html`<li>${l.quantity > 1 ? `${l.quantity} × ` : ""}${l.title}</li>`)}
    </ul>
    ${
      c.status === "active" && c.nextBillingAt
        ? html`<p>
            Nächste Box:
            <strong>${formatDeliveryDate(c.nextBillingAt)}</strong> (${nextDelivery(c)}.
            Lieferung)${found.charging ? " – wird gerade abgebucht" : ""}
          </p>`
        : null
    }
    ${
      c.status === "cancelled" && c.endsAfterDelivery !== null
        ? html`<p>
            Gekündigt – dein Abo endet nach der ${c.endsAfterDelivery}.
            Lieferung${
              c.nextBillingAt && c.deliveries < c.endsAfterDelivery
                ? `, die nächste kommt zum ${formatDeliveryDate(c.nextBillingAt)}`
                : ""
            }.
          </p>`
        : null
    }
    ${c.status === "paused" ? html`<p>Dein Abo ist pausiert. Bitte melde dich beim Kundenservice, um es fortzusetzen.</p>` : null}
    ${running ? html`<p class="muted">${PAYMENT[c.billingProvider] ?? ""}</p>` : null}
    ${
      pause && c.status === "active"
        ? pause.ok
          ? html`<form method="post" action="${link(ctx, "pausieren")}">
              ${hidden(ctx, { n })}
              <p>
                Pausieren: Die Box zum ${formatDeliveryDate(c.nextBillingAt!)} entfällt, die nächste
                kommt zum ${formatDeliveryDate(pause.until)}.
                ${
                  pause.left === 0
                    ? "Danach ist dieses Jahr keine Pause mehr möglich."
                    : `Danach noch ${pause.left}× in diesem Jahr möglich.`
                }
              </p>
              ${input.settings.pauseNote ? html`<p class="muted">${input.settings.pauseNote}</p>` : null}
              <div class="actions"><button type="submit">${CUSTOMER_ACTIONS.pause}</button></div>
            </form>`
          : html`<p class="muted">${pause.reason}</p>`
        : null
    }
    <div class="actions">
      ${canAddress ? html`<a class="button" href="${link(ctx, "adresse", { n })}">${CUSTOMER_ACTIONS.changeAddress}</a>` : null}
      ${
        running
          ? html`<form method="post" action="${link(ctx, "zahlungsart")}">
              ${hidden(ctx, { n })}<button type="submit">Zahlungsart ändern</button>
            </form>`
          : null
      }
      ${cancel.ok ? html`<a class="button" href="${link(ctx, "kuendigen", { n })}">Kündigen</a>` : null}
    </div>
  </section>`;
}

export function listView(ctx: ViewContext, input: ListInput) {
  return page({
    title: "Mein Abo",
    notice: input.notice,
    error: input.error,
    body: html`${
      input.contracts.length === 0
        ? html`<div class="card">
            <p>
              Zu deinem Konto haben wir kein Abo gefunden. Hast du mit einer anderen E-Mail-Adresse
              bestellt? Dann melde dich mit dieser an.
            </p>
          </div>`
        : input.contracts.map((c) => contractCard(ctx, c, input))
    }
    ${
      ctx.session
        ? html`<form method="post" action="${link(ctx, "abmelden")}">
            ${hidden(ctx)}<button type="submit">Abmelden</button>
          </form>`
        : null
    }
    ${cancelButtonLink(ctx)}`,
  });
}

/** Fehler mit Rückweg zur Übersicht */
export function errorView(ctx: ViewContext, message: string, status = "Das hat nicht geklappt") {
  return page({
    title: status,
    error: message,
    body: html`<div class="actions">
      <a class="button" href="${link(ctx, "")}">Zur Übersicht</a>
    </div>`,
  });
}

/* ---- Kündigen im Portal ---- */

export function cancelReasonsView(
  ctx: ViewContext,
  found: PortalContract,
  choices: CancelChoice[],
  endsAfterDelivery: number,
) {
  const n = found.contract.number;
  return page({
    title: `Abo ${n} kündigen`,
    body: html`<div class="card">
      <p>
        ${`Wenn du kündigst: ${cancelEffect(found.contract, endsAfterDelivery, found.charging)}`}
      </p>
      <form method="post" action="${link(ctx, "kuendigen")}">
        ${hidden(ctx, { n })}
        <fieldset style="border:0;padding:0;margin:0">
          <legend><strong>Magst du uns sagen, warum?</strong> (freiwillig)</legend>
          ${choices.map(
            (c) =>
              html`<label class="choice"
                ><input type="radio" name="reason" value="${c.id}" /> ${c.label}</label
              >`,
          )}
        </fieldset>
        <label for="abo-note">Möchtest du uns noch etwas sagen?</label>
        <textarea id="abo-note" name="note" rows="3" maxlength="1000"></textarea>
        <div class="actions">
          <button class="primary" type="submit">Weiter</button>
          <a class="button" href="${link(ctx, "")}">Abbrechen</a>
        </div>
      </form>
    </div>`,
  });
}

/** Zweiter Schritt: Angebot (falls passend) und Bestätigung mit „Jetzt kündigen“ */
export function cancelConfirmView(
  ctx: ViewContext,
  found: PortalContract,
  choice: CancelChoice | null,
  note: string,
  endsAfterDelivery: number,
) {
  const n = found.contract.number;
  const offer = choice?.offer ?? null;
  return page({
    title: offer ? offer.title : `Abo ${n} kündigen`,
    body: html`${
        offer
          ? html`<div class="card">
              <p>${offer.text}</p>
              <form method="post" action="${link(ctx, "angebot")}">
                ${hidden(ctx, { n, reason: choice!.id })}
                <div class="actions">
                  <button class="primary" type="submit">Angebot annehmen</button>
                </div>
              </form>
            </div>`
          : null
      }
      <div class="card">
        <p>
          ${`${offer ? "Oder doch kündigen? " : ""}${cancelEffect(found.contract, endsAfterDelivery, found.charging)}`}
        </p>
        <form method="post" action="${link(ctx, "kuendigen")}">
          ${hidden(ctx, { n, step: "confirm", reason: choice?.id ?? "", note })}
          <div class="actions">
            <button class="danger" type="submit">Jetzt kündigen</button>
            <a class="button" href="${link(ctx, "")}">Abo behalten</a>
          </div>
        </form>
      </div>`,
  });
}

export interface CancelDone {
  receivedAt: Date;
  cancellationId: string;
  applied: boolean;
  endsAfterDelivery: number | null;
  endedNow: boolean;
  email: string;
  summary: [string, string][];
}

/** Eingangsbestätigung auf der Seite (§ 312k Abs. 4 BGB) – zum Speichern oder Drucken */
export function cancelDoneView(ctx: ViewContext, done: CancelDone) {
  const outcome = done.endedNow
    ? "Dein Abo ist beendet. Es kommt keine weitere Lieferung."
    : done.applied && done.endsAfterDelivery !== null
      ? `Dein Abo endet nach der ${done.endsAfterDelivery}. Lieferung.`
      : "Wir prüfen deine Kündigung und melden uns per E-Mail, zu wann sie wirkt.";
  return page({
    title: "Kündigung eingegangen",
    body: html`<div class="card">
      <p><strong>Eingegangen am ${dateTime.format(done.receivedAt)} Uhr.</strong></p>
      <p>${outcome}</p>
      <ul>
        ${done.summary.map(([k, v]) => html`<li>${k}: ${v}</li>`)}
      </ul>
      <p class="muted">
        Vorgangsnummer ${done.cancellationId.slice(0, 8).toUpperCase()}. Eine Bestätigung schicken
        wir an ${done.email}. Du kannst diese Seite speichern oder drucken.
      </p>
      <div class="actions">
        <button type="button" onclick="window.print()">Drucken</button>
        <a class="button" href="${link(ctx, "")}">Zur Übersicht</a>
      </div>
    </div>`,
  });
}

/* ---- Kündigungsbutton ohne Anmeldung (§ 312k BGB) ---- */

export interface CancelButtonValues {
  name: string;
  email: string;
  contract: string;
  kind: "ordinary" | "extraordinary";
  reason: string;
  when: "next" | "date";
  date: string;
}

export const EMPTY_CANCEL_BUTTON: CancelButtonValues = {
  name: "",
  email: "",
  contract: "",
  kind: "ordinary",
  reason: "",
  when: "next",
  date: "",
};

const fieldError = (errors: Record<string, string>, name: string) =>
  errors[name] ? html`<p class="error" role="alert">${errors[name]}</p>` : null;

export function cancelButtonView(
  ctx: ViewContext,
  values: CancelButtonValues,
  errors: Record<string, string> = {},
) {
  const checked = (on: boolean) => (on ? html` checked` : null);
  return page({
    title: "Verträge hier kündigen",
    error: Object.keys(errors).length ? "Bitte die markierten Angaben prüfen." : null,
    body: html`<form class="card" method="post" action="${link(ctx, KUENDIGUNGSBUTTON)}">
      ${hidden(ctx)}
      <p>Hier kündigst du dein Abo ohne Anmeldung.</p>
      <label for="k-name">Vor- und Nachname</label>
      <input id="k-name" type="text" name="name" autocomplete="name" value="${values.name}" />
      ${fieldError(errors, "name")}
      <label for="k-email">E-Mail-Adresse deines Abos</label>
      <input id="k-email" type="email" name="email" autocomplete="email" value="${values.email}" />
      ${fieldError(errors, "email")}
      <label for="k-contract">Abo-Nummer oder Bestellnummer</label>
      <input id="k-contract" type="text" name="contract" value="${values.contract}" />
      <p class="muted">
        Steht in der Bestätigung deines Abos. Weißt du sie nicht, schreib, was du abonniert hast.
      </p>
      ${fieldError(errors, "contract")}
      <fieldset style="border:0;padding:0;margin:.75rem 0 0">
        <legend><strong>Art der Kündigung</strong></legend>
        <label class="choice"
          ><input
            type="radio"
            name="kind"
            value="ordinary"
            ${checked(values.kind === "ordinary")}
          />
          Ordentliche Kündigung</label
        >
        <label class="choice"
          ><input
            type="radio"
            name="kind"
            value="extraordinary"
            ${checked(values.kind === "extraordinary")}
          />
          Außerordentliche Kündigung (aus wichtigem Grund)</label
        >
      </fieldset>
      <label for="k-reason">Grund (bei außerordentlicher Kündigung nötig)</label>
      <textarea id="k-reason" name="reason" rows="3" maxlength="1000">${values.reason}</textarea>
      ${fieldError(errors, "reason")}
      <fieldset style="border:0;padding:0;margin:.75rem 0 0">
        <legend><strong>Zu wann?</strong></legend>
        <label class="choice"
          ><input type="radio" name="when" value="next" ${checked(values.when === "next")} /> Zum
          nächstmöglichen Zeitpunkt</label
        >
        <label class="choice"
          ><input type="radio" name="when" value="date" ${checked(values.when === "date")} /> Zu
          einem bestimmten Datum</label
        >
      </fieldset>
      <input type="date" name="date" aria-label="Datum der Kündigung" value="${values.date}" />
      ${fieldError(errors, "date")}
      <div class="actions">
        <button class="primary" type="submit">Weiter zur Bestätigung</button>
      </div>
    </form>`,
  });
}

export const cancelButtonSummary = (v: CancelButtonValues): [string, string][] => [
  ["Name", v.name],
  ["E-Mail", v.email],
  ["Vertrag", v.contract],
  ["Art", v.kind === "ordinary" ? "Ordentliche Kündigung" : "Außerordentliche Kündigung"],
  ...(v.reason ? ([["Grund", v.reason]] as [string, string][]) : []),
  [
    "Zeitpunkt",
    v.when === "next"
      ? "Zum nächstmöglichen Zeitpunkt"
      : new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeZone: "UTC" }).format(
          new Date(`${v.date}T00:00:00Z`),
        ),
  ],
];

/** Bestätigungsseite mit der Schaltfläche „jetzt kündigen“ (§ 312k Abs. 2 Satz 2 Nr. 2 BGB) */
export function cancelButtonConfirmView(ctx: ViewContext, values: CancelButtonValues) {
  const fields = { ...values };
  return page({
    title: "Kündigung bestätigen",
    body: html`<div class="card">
      <ul>
        ${cancelButtonSummary(values).map(([k, v]) => html`<li>${k}: ${v}</li>`)}
      </ul>
      <form method="post" action="${link(ctx, KUENDIGUNGSBUTTON)}">
        ${hidden(ctx, { ...fields, step: "confirm" })}
        <div class="actions"><button class="danger" type="submit">Jetzt kündigen</button></div>
      </form>
      <form method="post" action="${link(ctx, KUENDIGUNGSBUTTON)}">
        ${hidden(ctx, { ...fields, step: "edit" })}
        <div class="actions"><button type="submit">Angaben ändern</button></div>
      </form>
    </div>`,
  });
}

/* ---- Adresse ---- */

export function addressView(
  ctx: ViewContext,
  n: number,
  values: Address,
  errors: Record<string, string> = {},
) {
  const input = (name: keyof Address, label: string, autocomplete: string) =>
    html`<label for="a-${name}">${label}</label>
      <input
        id="a-${name}"
        type="text"
        name="${name}"
        autocomplete="${autocomplete}"
        value="${values[name]}"
      />
      ${fieldError(errors, name)}`;
  return page({
    title: `Lieferadresse für Abo ${n}`,
    error: Object.keys(errors).length ? "Bitte die markierten Angaben prüfen." : null,
    body: html`<form class="card" method="post" action="${link(ctx, "adresse")}">
      ${hidden(ctx, { n })} ${input("firstName", "Vorname", "given-name")}
      ${input("lastName", "Nachname", "family-name")}
      ${input("company", "Firma (optional)", "organization")}
      ${input("address1", "Straße und Hausnummer", "address-line1")}
      ${input("address2", "Adresszusatz (optional)", "address-line2")}
      ${input("zip", "Postleitzahl", "postal-code")} ${input("city", "Ort", "address-level2")}
      <label for="a-country">Land</label>
      <select id="a-country" name="countryCode" autocomplete="country">
        ${Object.entries(COUNTRIES).map(
          ([code, name]) =>
            html`<option value="${code}" ${code === values.countryCode ? html` selected` : null}>
              ${name}
            </option>`,
        )}
      </select>
      ${fieldError(errors, "countryCode")}
      <p class="muted">Die neue Adresse gilt ab der nächsten Lieferung.</p>
      <div class="actions">
        <button class="primary" type="submit">Speichern</button>
        <a class="button" href="${link(ctx, "")}">Abbrechen</a>
      </div>
    </form>`,
  });
}
