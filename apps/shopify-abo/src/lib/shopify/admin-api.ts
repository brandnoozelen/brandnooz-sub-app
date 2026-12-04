/*
 * Schlanker GraphQL-Client für die Admin-API. Drosselung (THROTTLED) und 5xx werden mit Abstand
 * wiederholt; GraphQL-Fehler werfen. Version aus SHOPIFY_API_VERSION.
 */

export class AdminApiError extends Error {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface AdminClient {
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
}

export function adminClient(input: {
  shop: string;
  accessToken: string;
  apiVersion: string;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}): AdminClient {
  const doFetch = input.fetchImpl ?? fetch;
  const sleep = input.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const url = `https://${input.shop}/admin/api/${input.apiVersion}/graphql.json`;
  const maxRetries = input.maxRetries ?? 4;

  return {
    async graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
      for (let attempt = 0; ; attempt++) {
        const res = await doFetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Shopify-Access-Token": input.accessToken,
          },
          body: JSON.stringify({ query, variables }),
        });
        if (res.status === 401) throw new AdminApiError("Token ungültig (401)");
        if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        if (!res.ok) throw new AdminApiError(`Admin-API ${res.status}`);
        const json = (await res.json()) as {
          data?: T;
          errors?: { message: string; extensions?: { code?: string } }[];
        };
        const throttled = json.errors?.some((e) => e.extensions?.code === "THROTTLED");
        if (throttled && attempt < maxRetries) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        if (json.errors?.length) throw new AdminApiError(json.errors[0]!.message, json.errors);
        return json.data as T;
      }
    },
  };
}
