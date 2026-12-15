import { and, eq } from "drizzle-orm";
import type { Tx } from "../client.js";
import { providerAccounts } from "../schema/index.js";
import { open, seal, type Keyring } from "../secret-box.js";
import type { BillingProvider } from "./contracts.js";

/** Anbieter, bei denen die App selbst abbucht (Weg B) */
export type ExternalProvider = Exclude<BillingProvider, "shopify">;
export const EXTERNAL_PROVIDERS: readonly ExternalProvider[] = [
  "adyen",
  "gocardless",
  "paypal_direct",
];

export const providerContext = (shopId: string, provider: ExternalProvider) =>
  `provider_accounts:${shopId}:${provider}`;

export interface ProviderAccount {
  provider: ExternalProvider;
  sandbox: boolean;
  /** Entschlüsselt; Felder je Anbieter prüft die App (Zod) */
  credentials: Record<string, string>;
  updatedAt: Date;
}

/** Zugang speichern bzw. ersetzen (verschlüsselt) */
export async function saveProviderAccount(
  tx: Tx,
  shopId: string,
  input: { provider: ExternalProvider; sandbox: boolean; credentials: Record<string, string> },
  keyring: Keyring,
): Promise<void> {
  const credentialsEncrypted = seal(
    JSON.stringify(input.credentials),
    keyring,
    providerContext(shopId, input.provider),
  );
  await tx
    .insert(providerAccounts)
    .values({ shopId, provider: input.provider, sandbox: input.sandbox, credentialsEncrypted })
    .onConflictDoUpdate({
      target: [providerAccounts.shopId, providerAccounts.provider],
      set: { sandbox: input.sandbox, credentialsEncrypted, updatedAt: new Date() },
    });
}

/** Zugang des Shops im Kontext; null, wenn keiner hinterlegt ist */
export async function getProviderAccount(
  tx: Tx,
  shopId: string,
  provider: ExternalProvider,
  keyring: Keyring,
): Promise<ProviderAccount | null> {
  const [row] = await tx
    .select()
    .from(providerAccounts)
    .where(and(eq(providerAccounts.shopId, shopId), eq(providerAccounts.provider, provider)));
  if (!row) return null;
  return {
    provider,
    sandbox: row.sandbox,
    credentials: JSON.parse(
      open(row.credentialsEncrypted, keyring, providerContext(shopId, provider)),
    ) as Record<string, string>,
    updatedAt: row.updatedAt,
  };
}

/** Übersicht für die Einstellungsseite – ohne Geheimnisse */
export async function listProviderAccounts(
  tx: Tx,
): Promise<{ provider: ExternalProvider; sandbox: boolean; updatedAt: Date }[]> {
  const rows = await tx
    .select({
      provider: providerAccounts.provider,
      sandbox: providerAccounts.sandbox,
      updatedAt: providerAccounts.updatedAt,
    })
    .from(providerAccounts);
  return rows.filter(
    (r): r is typeof r & { provider: ExternalProvider } => r.provider !== "shopify",
  );
}
