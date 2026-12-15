import type { ExternalProvider, ProviderAccount } from "@bnz-abo/db";
import { adyenProvider } from "./adyen";
import { CREDENTIALS } from "./credentials";
import { gocardlessProvider } from "./gocardless";
import { paypalProvider } from "./paypal";
import { ProviderError, type Fetch, type Provider } from "./types";

export * from "./types";

/** Anbieter-Client aus dem gespeicherten Zugang; prüft die Zugangsdaten mit Zod */
export function providerClient(account: ProviderAccount, fetchImpl: Fetch = fetch): Provider {
  const parsed = CREDENTIALS[account.provider].safeParse(account.credentials);
  if (!parsed.success)
    throw new ProviderError(
      `Zugang ${account.provider} unvollständig: ${parsed.error.issues.map((i) => i.message).join(", ")}`,
    );
  const factories: Record<ExternalProvider, (c: never) => Provider> = {
    adyen: (c) => adyenProvider(c, account.sandbox, fetchImpl),
    gocardless: (c) => gocardlessProvider(c, account.sandbox, fetchImpl),
    paypal_direct: (c) => paypalProvider(c, account.sandbox, fetchImpl),
  };
  return factories[account.provider](parsed.data as never);
}
