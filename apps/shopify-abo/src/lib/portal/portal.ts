import {
  PAYMENT_UPDATE_JOB,
  PortalError,
  acceptRetentionOffer,
  cancelChoices,
  cancelFromPortal,
  consumePortalLink,
  createCancellation,
  endPortalSession,
  enqueueJob,
  findShopIdByDomain,
  listPortalContracts,
  notePortalChange,
  pauseFromPortal,
  portalSessionEmail,
  portalSettings,
  requestPortalLink,
  withShop,
  type Database,
  type PortalChange,
  type PortalIdentity,
  type Tx,
} from "@bnz-abo/db";
import { berlinDay, cancelCheck } from "@bnz-abo/core";
import { z } from "zod";
import type { AdminClient } from "../shopify/admin-api";
import { checkFormToken, checkNotice, formToken, signNotice } from "./form-token";
import { verifyProxyRequest, type ProxyContext } from "./proxy-signature";
import {
  PORTAL_SYNC_JOB,
  loadAddress,
  parseAddress,
  updateAddress,
  type PortalSync,
} from "./shopify-sync";
import {
  EMPTY_CANCEL_BUTTON,
  addressView,
  cancelButtonConfirmView,
  cancelButtonSummary,
  cancelButtonView,
  cancelConfirmView,
  cancelDoneView,
  cancelReasonsView,
  errorView,
  link,
  linkSentView,
  listView,
  loginView,
  type CancelButtonValues,
  type ViewContext,
} from "./views";

/*
 * Kundenportal hinter dem App-Proxy (https://<shop>/apps/abo/…). Jede Anfrage: Signatur von
 * Shopify prüfen, Shop nachschlagen, Kunde erkennen (Shopify-Konto oder Sitzung aus dem
 * Anmeldelink), bei POST das Formular-Token prüfen. Antworten als application/liquid, damit der
 * Shop sie im Theme zeigt; nach Änderungen Weiterleitung (POST → GET) mit signiertem Hinweis.
 */

export interface PortalDeps {
  db: Database;
  secret: string;
  /** Admin-Client mit dem Offline-Token des Shops */
  admin: (shop: string) => Promise<AdminClient>;
  now?: () => Date;
}

interface Who {
  identity: PortalIdentity;
  /** Für das Formular-Token */
  key: string;
}

interface Request_ {
  proxy: ProxyContext;
  shopId: string;
  method: "GET" | "POST";
  path: string;
  query: URLSearchParams;
  form: URLSearchParams;
  now: Date;
  deps: PortalDeps;
}

const HEADERS = {
  "Content-Type": "application/liquid; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

/**
 * Seiten immer mit 200: der Kunde soll unsere Meldung im Theme sehen, nicht eine Fehlerseite
 * des Shops (ob der App-Proxy andere Status samt Inhalt durchreicht, ist nicht belegt).
 */
const liquid = (body: string) => new Response(body, { status: 200, headers: HEADERS });
const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
const plain = (text: string, status: number) =>
  new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

const numberParam = (value: string | null) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n < 1e9 ? n : null;
};

export async function handlePortal(
  request: Request,
  path: string[],
  deps: PortalDeps,
): Promise<Response> {
  const now = deps.now?.() ?? new Date();
  const url = new URL(request.url);
  const proxy = verifyProxyRequest(url.searchParams, deps.secret, now);
  if (!proxy) return plain("Ungültige Anfrage", 401);
  if (request.method !== "GET" && request.method !== "POST")
    return plain("Methode nicht erlaubt", 405);
  const shop = await findShopIdByDomain(deps.db, proxy.shop);
  if (!shop || shop.uninstalledAt) return plain("Shop unbekannt", 404);

  let form = new URLSearchParams();
  if (request.method === "POST") {
    const body = await request.text();
    if (body.length > 20_000) return plain("Anfrage zu groß", 413);
    form = new URLSearchParams(body);
  }
  const req: Request_ = {
    proxy,
    shopId: shop.id,
    method: request.method,
    path: path.join("/"),
    query: url.searchParams,
    form,
    now,
    deps,
  };
  try {
    return await withShop(deps.db, shop.id, (tx) => route(tx, req));
  } catch (error) {
    if (error instanceof PortalError) {
      const session = form.get("s") ?? url.searchParams.get("s");
      return liquid(errorView(viewContext(req, session, "anon"), error.message));
    }
    console.error("[portal]", error);
    return liquid(
      errorView(
        viewContext(req, null, "anon"),
        "Gerade klappt etwas nicht. Bitte versuch es in ein paar Minuten noch einmal.",
        "Technischer Fehler",
      ),
    );
  }
}

function viewContext(req: Request_, session: string | null, key: string): ViewContext {
  return {
    prefix: req.proxy.pathPrefix,
    session,
    token: formToken(req.deps.secret, req.proxy.shop, key, req.now),
  };
}

/** Kunde: Shopify-Konto vor Sitzung aus dem Anmeldelink */
async function identify(
  tx: Tx,
  req: Request_,
): Promise<{ who: Who | null; session: string | null; expired: boolean }> {
  if (req.proxy.customerId)
    return {
      who: {
        identity: {
          kind: "customer",
          customerGid: `gid://shopify/Customer/${req.proxy.customerId}`,
        },
        key: `customer:${req.proxy.customerId}`,
      },
      session: null,
      expired: false,
    };
  const session = req.form.get("s") ?? req.query.get("s");
  if (!session) return { who: null, session: null, expired: false };
  const email = await portalSessionEmail(tx, session, req.now);
  if (!email) return { who: null, session: null, expired: true };
  return {
    who: { identity: { kind: "email", email }, key: `session:${session}` },
    session,
    expired: false,
  };
}

async function route(tx: Tx, req: Request_): Promise<Response> {
  const { who, session, expired } = await identify(tx, req);
  const key = who?.key ?? "anon";
  const ctx = viewContext(req, session, key);
  const get = (name: string) => (req.form.get(name) ?? "").trim();

  if (
    req.method === "POST" &&
    !checkFormToken(req.deps.secret, req.proxy.shop, key, get("_t"), req.now)
  ) {
    // Abgelaufene Seite (Token älter als 1–2 Stunden) oder fremde Seite
    return liquid(
      expired
        ? loginView(viewContext(req, null, "anon"), {
            error: "Deine Anmeldung ist abgelaufen. Bitte melde dich neu an.",
          })
        : errorView(
            ctx,
            "Die Seite war zu lange offen. Bitte lade sie neu und versuch es noch einmal.",
          ),
    );
  }

  // Ohne Anmeldung erreichbar: Anmeldung, Kündigungsbutton
  if (req.path === "kuendigungsbutton") return cancelButton(tx, req, ctx, who);
  if (req.path === "anmelden") {
    if (req.method === "GET") {
      const newSession = await consumePortalLink(tx, req.shopId, req.query.get("t") ?? "", req.now);
      if (!newSession)
        return liquid(
          loginView(ctx, {
            error:
              "Der Link ist abgelaufen oder wurde schon benutzt. Fordere einfach einen neuen an.",
          }),
        );
      return redirect(link({ prefix: ctx.prefix, session: newSession }, ""));
    }
    const email = z.email().safeParse(get("email"));
    if (!email.success)
      return liquid(
        loginView(ctx, {
          error: "Bitte eine gültige E-Mail-Adresse angeben.",
          email: get("email"),
        }),
      );
    await requestPortalLink(tx, req.shopId, email.data, req.now);
    return liquid(linkSentView(ctx));
  }

  if (!who)
    return liquid(
      loginView(
        ctx,
        expired ? { error: "Deine Anmeldung ist abgelaufen. Bitte melde dich neu an." } : {},
      ),
    );

  const n = numberParam(req.method === "POST" ? get("n") : req.query.get("n"));
  const done = (message: string) => {
    const m = message.slice(0, 300);
    return redirect(link(ctx, "", { m, ms: signNotice(req.deps.secret, req.proxy.shop, m) }));
  };
  const sync = (payload: PortalSync) =>
    enqueueJob(tx, { shopId: req.shopId, type: PORTAL_SYNC_JOB, payload: { ...payload } });
  const afterChange = async (change: PortalChange, n: number) => {
    if (change.nextBillingAt) await sync({ contractId: change.contractId, action: "next_billing" });
    if (change.discount)
      await sync({
        contractId: change.contractId,
        action: "discount",
        ...change.discount,
        title: `Treuerabatt ${change.discount.percent} % (Abo ${n}, ${berlinDay(req.now)})`,
      });
    return done(change.message);
  };
  const one = async (number: number | null) => {
    const [found] = number ? await listPortalContracts(tx, who.identity, req.now, number) : [];
    if (!found)
      throw new PortalError("Dieses Abo gibt es nicht oder es gehört zu einem anderen Konto.");
    return found;
  };

  switch (`${req.method} ${req.path}`) {
    case "GET ": {
      const m = req.query.get("m");
      const notice =
        m && checkNotice(req.deps.secret, req.proxy.shop, m, req.query.get("ms") ?? "") ? m : null;
      return liquid(
        listView(ctx, {
          contracts: await listPortalContracts(tx, who.identity, req.now),
          settings: await portalSettings(tx, req.shopId),
          now: req.now,
          notice,
        }),
      );
    }
    case "POST abmelden":
      if (session) await endPortalSession(tx, session);
      return redirect(link({ prefix: ctx.prefix, session: null }, ""));

    case "POST pausieren": {
      if (!n) throw new PortalError("Abo fehlt.");
      return afterChange(await pauseFromPortal(tx, req.shopId, who.identity, n, req.now), n);
    }

    case "GET kuendigen":
    case "POST kuendigen": {
      const found = await one(n);
      const check = cancelCheck(found.contract, found.charging);
      if (!check.ok) throw new PortalError(check.reason);
      const choices = await cancelChoices(tx, req.shopId, found, req.now);
      if (req.method === "GET")
        return liquid(cancelReasonsView(ctx, found, choices, check.endsAfterDelivery));
      const choice = choices.find((c) => c.id === get("reason")) ?? null;
      const note = get("note").slice(0, 1000);
      if (get("step") !== "confirm")
        return liquid(cancelConfirmView(ctx, found, choice, note, check.endsAfterDelivery));
      const r = await cancelFromPortal(
        tx,
        req.shopId,
        who.identity,
        found.contract.number,
        choice?.id ?? null,
        note,
        req.now,
      );
      return liquid(
        cancelDoneView(ctx, {
          ...r,
          email: found.contract.email,
          summary: [
            ["Vertrag", `Abo ${found.contract.number} · ${found.contract.terms.name}`],
            ["Art", "Ordentliche Kündigung zum nächstmöglichen Zeitpunkt"],
            ...(choice ? ([["Grund", choice.label]] as [string, string][]) : []),
          ],
        }),
      );
    }

    case "POST angebot": {
      if (!n) throw new PortalError("Abo fehlt.");
      return afterChange(
        await acceptRetentionOffer(tx, req.shopId, who.identity, n, get("reason"), req.now),
        n,
      );
    }

    case "GET adresse":
    case "POST adresse": {
      const found = await one(n);
      const c = found.contract;
      const { customerActions } = await portalSettings(tx, req.shopId);
      if (
        !customerActions.includes("changeAddress") ||
        !c.shopifyContractGid ||
        c.status === "ended" ||
        c.status === "failed"
      )
        throw new PortalError(
          "Die Adresse für dieses Abo können wir hier nicht ändern. Bitte melde dich beim Kundenservice.",
        );
      const admin = await req.deps.admin(req.proxy.shop);
      if (req.method === "GET") {
        const current = await loadAddress(admin, c.shopifyContractGid);
        if (!current)
          throw new PortalError(
            "Dieses Abo wird nicht per Versand geliefert. Bitte melde dich beim Kundenservice.",
          );
        return liquid(addressView(ctx, c.number, current));
      }
      const parsed = parseAddress(get);
      if (!parsed.ok) {
        const values = Object.fromEntries(
          [
            "firstName",
            "lastName",
            "company",
            "address1",
            "address2",
            "zip",
            "city",
            "countryCode",
          ].map((k) => [k, get(k)]),
        ) as never;
        return liquid(addressView(ctx, c.number, values, parsed.fieldErrors));
      }
      try {
        await updateAddress(admin, c.shopifyContractGid, parsed.data);
      } catch (error) {
        console.warn("[portal] Adresse", c.number, error);
        throw new PortalError(
          "Shopify hat die Adresse nicht angenommen. Bitte prüfe sie oder melde dich beim Kundenservice.",
        );
      }
      await notePortalChange(tx, req.shopId, c.id, "address_changed", {
        zip: parsed.data.zip,
        city: parsed.data.city,
      });
      return done(`Die neue Lieferadresse für Abo ${c.number} gilt ab der nächsten Lieferung.`);
    }

    case "POST zahlungsart": {
      const found = await one(n);
      const c = found.contract;
      if (c.billingProvider !== "shopify" || !c.shopifyContractGid)
        throw new PortalError(
          "Deine Zahlungsart ändern wir gern für dich – bitte melde dich beim Kundenservice.",
        );
      await enqueueJob(tx, {
        shopId: req.shopId,
        type: PAYMENT_UPDATE_JOB,
        payload: { contractId: c.id },
      });
      await notePortalChange(tx, req.shopId, c.id, "payment_update_requested");
      return done(
        "Du bekommst gleich eine E-Mail vom Shop. Darüber änderst du deine Zahlungsart sicher.",
      );
    }

    default:
      return liquid(errorView(ctx, "Diese Seite gibt es nicht.", "Nicht gefunden"));
  }
}

/* ---- Kündigungsbutton (§ 312k BGB): ohne Anmeldung, zwei Schritte ---- */

const cancelButtonSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Bitte deinen Namen angeben.")
      .max(120, "Höchstens 120 Zeichen."),
    email: z.email("Bitte eine gültige E-Mail-Adresse angeben."),
    contract: z
      .string()
      .trim()
      .min(1, "Bitte die Abo- oder Bestellnummer angeben.")
      .max(200, "Höchstens 200 Zeichen."),
    kind: z.enum(["ordinary", "extraordinary"], { error: "Bitte die Art der Kündigung wählen." }),
    reason: z.string().trim().max(1000, "Höchstens 1000 Zeichen."),
    when: z.enum(["next", "date"], { error: "Bitte den Zeitpunkt wählen." }),
    date: z.string().trim(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "extraordinary" && v.reason.length < 3)
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Bitte den wichtigen Grund angeben.",
      });
    if (v.when === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v.date))
      ctx.addIssue({ code: "custom", path: ["date"], message: "Bitte ein Datum wählen." });
  });

async function cancelButton(tx: Tx, req: Request_, ctx: ViewContext, who: Who | null) {
  const get = (name: string) => (req.form.get(name) ?? "").trim();
  if (req.method === "GET")
    return liquid(
      cancelButtonView(ctx, {
        ...EMPTY_CANCEL_BUTTON,
        email: who?.identity.kind === "email" ? who.identity.email : "",
      }),
    );
  const raw: CancelButtonValues = {
    name: get("name"),
    email: get("email"),
    contract: get("contract"),
    kind: get("kind") === "extraordinary" ? "extraordinary" : "ordinary",
    reason: get("reason"),
    when: get("when") === "date" ? "date" : "next",
    date: get("date"),
  };
  const parsed = cancelButtonSchema.safeParse(raw);
  const errors: Record<string, string> = {};
  if (!parsed.success) for (const i of parsed.error.issues) errors[String(i.path[0])] ??= i.message;
  if (parsed.success && raw.when === "date" && raw.date < berlinDay(req.now))
    errors.date = "Das Datum liegt in der Vergangenheit.";
  const values = { ...raw, date: raw.when === "date" ? raw.date : "" };
  if (Object.keys(errors).length > 0 || get("step") === "edit")
    return liquid(cancelButtonView(ctx, values, errors));
  if (get("step") !== "confirm") return liquid(cancelButtonConfirmView(ctx, values));
  const r = await createCancellation(
    tx,
    req.shopId,
    {
      name: values.name,
      email: values.email,
      contract: values.contract,
      kind: values.kind,
      reason: values.reason,
      effectiveDate: values.when === "date" ? values.date : null,
    },
    req.now,
  );
  return liquid(
    cancelDoneView(ctx, { ...r, email: values.email, summary: cancelButtonSummary(values) }),
  );
}
