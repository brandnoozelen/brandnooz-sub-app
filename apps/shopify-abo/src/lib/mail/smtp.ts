/*
 * Quelle: wawisys apps/admin/src/lib/mail.ts und mail-rules.ts (Stand 03.12.2026).
 * Abo-App: SMTP ist optional (ohne SMTP_HOST bleiben Mails im Ausgang „pending“), Transport erst
 * beim ersten Gebrauch, Absender aus MAIL_FROM, kein buttonMail (Layout in render.ts).
 */
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../env";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "mailpit"];

/**
 * Adressen, die es per Definition nicht gibt (RFC 2606/6761): example.com/.net/.org und die
 * Endungen .test, .example, .invalid, .localhost. Mails dorthin kämen nie an und schaden nur dem
 * Ruf des Mailversands.
 */
const RESERVED =
  /@(?:[^@]+\.)?(?:example\.(?:com|net|org)|[^@]+\.(?:test|example|invalid|localhost))$/i;

export function isUndeliverable(address: string): boolean {
  const plain = /<([^>]+)>/.exec(address)?.[1] ?? address;
  return RESERVED.test(plain.trim());
}

/** Ist ein SMTP-Zugang eingetragen? Sonst verschickt die App nichts (Entscheidung 55). */
export function smtpConfigured(): boolean {
  return Boolean(env().SMTP_HOST);
}

let transport: Transporter | undefined;

function getTransport(): Transporter {
  const e = env();
  if (!e.SMTP_HOST) throw new Error("SMTP_HOST fehlt");
  transport ??= nodemailer.createTransport({
    host: e.SMTP_HOST,
    port: e.SMTP_PORT,
    secure: e.SMTP_PORT === 465,
    // Außer lokal immer verschlüsselt (STARTTLS), sonst gingen Zugangsdaten im Klartext raus.
    requireTLS: e.SMTP_PORT !== 465 && !LOCAL_HOSTS.includes(e.SMTP_HOST),
    auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASSWORD } : undefined,
  });
  return transport;
}

export interface Mail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Anzeigename statt dem aus MAIL_FROM, z. B. der Shop; die Absenderadresse bleibt */
  fromName?: string;
  replyTo?: string;
  attachments?: { filename: string; content: string; contentType: string }[];
}

export type SendMail = (mail: Mail) => Promise<void>;

/** Eine Mail verschicken; wirft bei einem SMTP-Fehler (der Ausgang zählt dann einen Versuch). */
export const sendMail: SendMail = async ({ fromName, ...mail }) => {
  const e = env();
  const address = /<([^>]+)>/.exec(e.MAIL_FROM)?.[1] ?? e.MAIL_FROM;
  const from = fromName ? { name: fromName, address } : e.MAIL_FROM;
  try {
    await getTransport().sendMail({ from, replyTo: mail.replyTo ?? e.MAIL_REPLY_TO, ...mail });
  } catch (error) {
    // Nur die Domain des Empfängers ins Log, keine vollständige Adresse.
    const domain = mail.to.split("@").pop()?.replace(/>$/, "") ?? "?";
    throw new Error(`SMTP („${mail.subject}“ an …@${domain}): ${smtpReason(error)}`, {
      cause: error,
    });
  }
};

function smtpReason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const e = error as Error & { code?: string; responseCode?: number; response?: string };
  return [e.code, e.responseCode, e.response ?? e.message].filter(Boolean).join(" ");
}

/** Beim Start des Workers einmal prüfen, ob SMTP erreichbar ist und die Anmeldung klappt. */
export async function checkSmtp(): Promise<void> {
  const e = env();
  if (!e.SMTP_HOST) {
    console.log("[mail] kein SMTP_HOST – Mails bleiben im Ausgang");
    return;
  }
  try {
    await getTransport().verify();
    console.log(`[mail] SMTP ok (${e.SMTP_HOST}:${e.SMTP_PORT})`);
  } catch (error) {
    console.error(
      `[mail] SMTP nicht nutzbar (${e.SMTP_HOST}:${e.SMTP_PORT}): ${smtpReason(error)}`,
    );
  }
}
