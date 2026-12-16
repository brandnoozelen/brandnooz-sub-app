import type { MailTemplateText } from "@bnz-abo/core";
import {
  claimPendingMails,
  contracts,
  countDueMails,
  inArray,
  listMailTemplateTexts,
  markMailFailed,
  markMailSent,
  markMailSkipped,
  type Tx,
} from "@bnz-abo/db";
import type { AdminClient } from "../shopify/admin-api";
import { renderMail, type MailContract, type MailShop } from "./render";
import { isUndeliverable, type SendMail } from "./smtp";

/*
 * Ausgang abarbeiten (Job `mail_send`, Entscheidung 55): wartende Mails des Shops holen (gesperrt,
 * SKIP LOCKED), rendern, verschicken und vermerken. Ein Fehler betrifft nur die eine Mail (Versuch
 * zählt, später erneut); der Job selbst schlägt nicht fehl, sonst würde die Transaktion auch die
 * schon verschickten Mails wieder auf „pending“ setzen.
 */

export const MAIL_BATCH = 50;

export interface OutboxResult {
  sent: number;
  skipped: number;
  retry: number;
  failed: number;
  /** Es warten noch fällige Mails – Job gleich noch einmal */
  more: boolean;
}

export async function sendPendingMails(
  tx: Tx,
  deps: { send: SendMail; shop: MailShop; now: Date; limit?: number },
): Promise<OutboxResult> {
  const result: OutboxResult = { sent: 0, skipped: 0, retry: 0, failed: 0, more: false };
  const batch = await claimPendingMails(tx, deps.now, deps.limit ?? MAIL_BATCH);
  if (batch.length === 0) return result;

  const ids = [...new Set(batch.map((m) => m.contractId).filter((id): id is string => !!id))];
  const rows = ids.length
    ? await tx
        .select({
          id: contracts.id,
          number: contracts.number,
          terms: contracts.terms,
          nextBillingAt: contracts.nextBillingAt,
          giftInfo: contracts.giftInfo,
        })
        .from(contracts)
        .where(inArray(contracts.id, ids))
    : [];
  const byId = new Map<string, MailContract>(
    rows.map((c) => [
      c.id,
      {
        number: c.number,
        planName: c.terms.name,
        nextBillingAt: c.nextBillingAt,
        giftInfo: c.giftInfo,
      },
    ]),
  );
  const custom = new Map<string, MailTemplateText>(
    (await listMailTemplateTexts(tx)).map((t) => [
      t.key,
      { subject: t.subject, heading: t.heading, intro: t.intro, outro: t.outro },
    ]),
  );

  for (const mail of batch) {
    const rendered = renderMail({
      template: mail.template,
      data: mail.data,
      recipient: mail.recipient,
      createdAt: mail.createdAt,
      contract: mail.contractId ? (byId.get(mail.contractId) ?? null) : null,
      shop: deps.shop,
      custom: custom.get(mail.template) ?? null,
      now: deps.now,
    });
    if ("skip" in rendered) {
      await markMailSkipped(tx, mail, rendered.skip);
      result.skipped++;
      continue;
    }
    if (isUndeliverable(mail.recipient)) {
      await markMailSkipped(tx, mail, "Adresse gibt es nicht (Testdomain)");
      result.skipped++;
      continue;
    }
    try {
      await deps.send({
        to: mail.recipient,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: rendered.attachments,
        fromName: rendered.internal ? `${deps.shop.name} Abo-App` : deps.shop.name,
      });
      await markMailSent(tx, mail, deps.now);
      result.sent++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = await markMailFailed(tx, mail, message, deps.now);
      if (status === "failed") result.failed++;
      else result.retry++;
      console.error(`[mail] ${mail.template} ${mail.id}: ${message}`);
    }
  }
  result.more = (await countDueMails(tx, deps.now)) > 0;
  return result;
}

/* ---------- Shop-Angaben für die Mails ---------- */

const SHOP_QUERY = /* GraphQL */ `
  query AboMailShop {
    shop {
      name
      primaryDomain {
        url
      }
    }
  }
`;

const shopCache = new Map<string, { shop: MailShop; until: number }>();
const SHOP_CACHE_MS = 60 * 60_000;

/**
 * Name und Adresse des Onlineshops (Hauptdomain, später z. B. https://www.brandnooz.de) – für
 * Links ins Kundenportal (/apps/abo). Eine Stunde zwischengespeichert; ohne Antwort von Shopify
 * gilt die myshopify-Domain.
 */
export async function mailShop(
  domain: string,
  admin: () => Promise<AdminClient>,
  now = Date.now(),
): Promise<MailShop> {
  const hit = shopCache.get(domain);
  if (hit && hit.until > now) return hit.shop;
  let shop: MailShop = { name: "brandnooz", url: `https://${domain}` };
  try {
    const data = await (
      await admin()
    ).graphql<{
      shop: { name: string; primaryDomain: { url: string } | null };
    }>(SHOP_QUERY);
    shop = {
      name: data.shop.name || shop.name,
      url: (data.shop.primaryDomain?.url ?? shop.url).replace(/\/+$/, ""),
    };
  } catch (error) {
    console.error(
      `[mail] Shop-Angaben für ${domain} nicht lesbar:`,
      error instanceof Error ? error.message : error,
    );
    return shop; // nicht zwischenspeichern, beim nächsten Lauf erneut fragen
  }
  shopCache.set(domain, { shop, until: now + SHOP_CACHE_MS });
  return shop;
}
