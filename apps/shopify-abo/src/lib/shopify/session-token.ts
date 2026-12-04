import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * Session-Token von App Bridge prüfen (JWT, HS256, signiert mit dem Client Secret). App Bridge
 * hängt es an jede fetch()-Anfrage als „Authorization: Bearer …“; beim ersten Laden steht es als
 * id_token in der URL. Ergebnis: die Shop-Domain, für die das Token gilt.
 */

export interface SessionClaims {
  iss: string;
  dest: string;
  aud: string;
  sub?: string;
  exp: number;
  nbf: number;
  iat?: number;
  jti?: string;
  sid?: string;
}

export class SessionTokenError extends Error {}

const LEEWAY_S = 10;

function b64urlJson(part: string): unknown {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

export function verifySessionToken(
  token: string,
  opts: { apiKey: string; apiSecret: string; now?: number },
): { shop: string; claims: SessionClaims } {
  const parts = token.split(".");
  if (parts.length !== 3) throw new SessionTokenError("Kein JWT");
  const [h, p, s] = parts as [string, string, string];

  const header = b64urlJson(h) as { alg?: string };
  if (header.alg !== "HS256") throw new SessionTokenError("Falscher Algorithmus");

  const expected = createHmac("sha256", opts.apiSecret).update(`${h}.${p}`).digest();
  const given = Buffer.from(s, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    throw new SessionTokenError("Signatur ungültig");

  const claims = b64urlJson(p) as SessionClaims;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S < now)
    throw new SessionTokenError("Abgelaufen");
  if (typeof claims.nbf !== "number" || claims.nbf - LEEWAY_S > now)
    throw new SessionTokenError("Noch nicht gültig");
  if (claims.aud !== opts.apiKey) throw new SessionTokenError("Falsche App");

  let shop: string;
  try {
    shop = new URL(claims.dest).hostname;
    if (new URL(claims.iss).hostname !== shop) throw new Error();
  } catch {
    throw new SessionTokenError("Shop passt nicht");
  }
  if (!shop.endsWith(".myshopify.com")) throw new SessionTokenError("Kein myshopify-Shop");
  return { shop, claims };
}

/** „Bearer …“ aus dem Authorization-Header */
export function bearer(header: string | null): string | null {
  const m = header?.match(/^Bearer\s+(.+)$/i);
  return m ? m[1]!.trim() : null;
}
