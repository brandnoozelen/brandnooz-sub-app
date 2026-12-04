import { createDb, keyringFromEnv, type Database, type Keyring } from "@bnz-abo/db";
import { env } from "./env";

// Eine Instanz pro Prozess – im Dev-Server überlebt sie Hot-Reloads über globalThis.
const g = globalThis as unknown as { aboDb?: Database; aboKeyring?: Keyring };

export function db(): Database {
  g.aboDb ??= createDb(env().DATABASE_URL);
  return g.aboDb;
}

export function keyring(): Keyring {
  g.aboKeyring ??= keyringFromEnv(process.env, env().SHOPIFY_API_SECRET);
  return g.aboKeyring;
}
