import { getContract, type Tx } from "@bnz-abo/db";
import { z } from "zod";
import { setNextBillingDate } from "../billing/shopify-billing";
import type { AdminClient } from "../shopify/admin-api";

/*
 * Änderungen aus dem Kundenportal in den Shopify-Vertrag übernehmen. Termin und Rabatt laufen
 * als Job (Wiederholung bei Fehlern); die Adresse direkt, damit der Kunde Fehler sofort sieht.
 * Draft-API: laut Doku veraltet zugunsten der Calculation-API, in 2026-10 aber vorhanden – wie A4.
 */

export const PORTAL_SYNC_JOB = "portal_sync";

export const portalSyncPayload = z.discriminatedUnion("action", [
  z.object({ contractId: z.uuid(), action: z.literal("next_billing") }),
  z.object({
    contractId: z.uuid(),
    action: z.literal("discount"),
    percent: z.number().int().min(1).max(100),
    cycles: z.number().int().min(1).max(24),
    /** Eindeutig je Angebot – derselbe Rabatt kommt bei Wiederholung nicht zweimal an den Vertrag */
    title: z.string().min(1).max(100),
  }),
]);
export type PortalSync = z.infer<typeof portalSyncPayload>;

interface UserError {
  message: string;
}

function check(errors: UserError[] | undefined, what: string) {
  if (errors && errors.length > 0)
    throw new Error(`${what}: ${errors.map((e) => e.message).join("; ")}`);
}

const DRAFT_BEGIN = /* GraphQL */ `
  mutation AboPortalDraft($id: ID!) {
    subscriptionContractUpdate(contractId: $id) {
      draft {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

const DRAFT_COMMIT = /* GraphQL */ `
  mutation AboPortalCommit($id: ID!) {
    subscriptionDraftCommit(draftId: $id) {
      contract {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

/** Entwurf öffnen, ändern, speichern */
async function withDraft(
  admin: AdminClient,
  contractGid: string,
  change: (draftId: string) => Promise<void>,
) {
  const begin = await admin.graphql<{
    subscriptionContractUpdate: { draft: { id: string } | null; userErrors: UserError[] };
  }>(DRAFT_BEGIN, { id: contractGid });
  check(begin.subscriptionContractUpdate.userErrors, "Vertrag ändern");
  const draftId = begin.subscriptionContractUpdate.draft?.id;
  if (!draftId) throw new Error("Vertrag ändern: kein Entwurf");
  await change(draftId);
  const c = await admin.graphql<{ subscriptionDraftCommit: { userErrors: UserError[] } }>(
    DRAFT_COMMIT,
    { id: draftId },
  );
  check(c.subscriptionDraftCommit.userErrors, "Vertrag speichern");
}

const DISCOUNTS = /* GraphQL */ `
  query AboContractDiscounts($id: ID!) {
    subscriptionContract(id: $id) {
      discounts(first: 50) {
        nodes {
          title
        }
      }
    }
  }
`;

const DISCOUNT_ADD = /* GraphQL */ `
  mutation AboPortalDiscount($id: ID!, $input: SubscriptionManualDiscountInput!) {
    subscriptionDraftDiscountAdd(draftId: $id, input: $input) {
      discountAdded {
        id
      }
      userErrors {
        message
      }
    }
  }
`;

/**
 * Rückhalte-Rabatt an den Vertrag: Shopify zieht ihn bei den nächsten `cycles` Bestellungen ab
 * (Weg A beim Abbuchen, Weg B in der Bestellung zur Zahlung beim Anbieter).
 */
export async function addContractDiscount(
  admin: AdminClient,
  contractGid: string,
  discount: { percent: number; cycles: number; title: string },
): Promise<{ added: boolean }> {
  const { subscriptionContract } = await admin.graphql<{
    subscriptionContract: { discounts: { nodes: { title: string | null }[] } } | null;
  }>(DISCOUNTS, { id: contractGid });
  if (!subscriptionContract) throw new Error(`Vertrag ${contractGid} nicht gefunden`);
  if (subscriptionContract.discounts.nodes.some((d) => d.title === discount.title))
    return { added: false };
  await withDraft(admin, contractGid, async (draftId) => {
    const r = await admin.graphql<{ subscriptionDraftDiscountAdd: { userErrors: UserError[] } }>(
      DISCOUNT_ADD,
      {
        id: draftId,
        input: {
          title: discount.title,
          value: { percentage: discount.percent },
          recurringCycleLimit: discount.cycles,
          entitledLines: { all: true },
        },
      },
    );
    check(r.subscriptionDraftDiscountAdd.userErrors, "Rabatt");
  });
  return { added: true };
}

/** Job portal_sync: Termin bzw. Rabatt nachziehen (idempotent) */
export async function runPortalSync(
  admin: AdminClient,
  tx: Tx,
  request: PortalSync,
): Promise<Record<string, unknown>> {
  const contract = await getContract(tx, request.contractId);
  if (!contract?.shopifyContractGid) return { note: "Kein Vertrag in Shopify" };
  const gid = contract.shopifyContractGid;
  switch (request.action) {
    case "next_billing":
      // Immer der aktuelle Stand der App (spätere Änderungen überholen frühere Jobs)
      if (!contract.nextBillingAt || contract.status !== "active")
        return { note: `Abo ist ${contract.status}` };
      await setNextBillingDate(admin, gid, contract.nextBillingAt);
      return { nextBillingAt: contract.nextBillingAt.toISOString() };
    case "discount":
      return addContractDiscount(admin, gid, request);
  }
}

/* ---- Lieferadresse ---- */

export const COUNTRIES = { DE: "Deutschland", AT: "Österreich" } as const;

const text = (max: number) => z.string().trim().max(max, `Höchstens ${max} Zeichen.`);
const required = (max: number, message: string) => text(max).min(1, message);

export const addressSchema = z
  .object({
    firstName: required(60, "Bitte den Vornamen angeben."),
    lastName: required(60, "Bitte den Nachnamen angeben."),
    company: text(80),
    address1: required(100, "Bitte Straße und Hausnummer angeben."),
    address2: text(100),
    zip: required(10, "Bitte die Postleitzahl angeben."),
    city: required(60, "Bitte den Ort angeben."),
    countryCode: z.enum(Object.keys(COUNTRIES) as [keyof typeof COUNTRIES], {
      error: "Bitte ein Land wählen.",
    }),
  })
  .superRefine((a, ctx) => {
    const ok = a.countryCode === "DE" ? /^\d{5}$/.test(a.zip) : /^\d{4}$/.test(a.zip);
    if (!ok)
      ctx.addIssue({
        code: "custom",
        path: ["zip"],
        message: `Die Postleitzahl hat in ${COUNTRIES[a.countryCode]} ${a.countryCode === "DE" ? 5 : 4} Ziffern.`,
      });
    if (!/\d/.test(a.address1))
      ctx.addIssue({
        code: "custom",
        path: ["address1"],
        message: "Bitte die Hausnummer angeben.",
      });
  });
export type Address = z.infer<typeof addressSchema>;

export function parseAddress(
  get: (name: string) => string,
): { ok: true; data: Address } | { ok: false; fieldErrors: Record<string, string> } {
  const r = addressSchema.safeParse(
    Object.fromEntries(Object.keys(addressSchema.shape).map((k) => [k, get(k)])),
  );
  if (r.success) return { ok: true, data: r.data };
  const fieldErrors: Record<string, string> = {};
  for (const issue of r.error.issues) fieldErrors[String(issue.path[0])] ??= issue.message;
  return { ok: false, fieldErrors };
}

const ADDRESS_QUERY = /* GraphQL */ `
  query AboContractAddress($id: ID!) {
    subscriptionContract(id: $id) {
      deliveryMethod {
        __typename
        ... on SubscriptionDeliveryMethodShipping {
          address {
            firstName
            lastName
            company
            address1
            address2
            zip
            city
            countryCodeV2
          }
        }
      }
    }
  }
`;

/** Aktuelle Lieferadresse; null, wenn der Vertrag nicht per Versand geliefert wird */
export async function loadAddress(
  admin: AdminClient,
  contractGid: string,
): Promise<Address | null> {
  const { subscriptionContract } = await admin.graphql<{
    subscriptionContract: {
      deliveryMethod: {
        __typename: string;
        address?: Record<string, string | null>;
      } | null;
    } | null;
  }>(ADDRESS_QUERY, { id: contractGid });
  const method = subscriptionContract?.deliveryMethod;
  if (!method || method.__typename !== "SubscriptionDeliveryMethodShipping" || !method.address)
    return null;
  const a = method.address;
  return {
    firstName: a.firstName ?? "",
    lastName: a.lastName ?? "",
    company: a.company ?? "",
    address1: a.address1 ?? "",
    address2: a.address2 ?? "",
    zip: a.zip ?? "",
    city: a.city ?? "",
    countryCode: (a.countryCodeV2 === "AT" ? "AT" : "DE") as Address["countryCode"],
  };
}

const DRAFT_UPDATE = /* GraphQL */ `
  mutation AboPortalAddress($id: ID!, $input: SubscriptionDraftInput!) {
    subscriptionDraftUpdate(draftId: $id, input: $input) {
      userErrors {
        message
      }
    }
  }
`;

/** Neue Lieferadresse an den Vertrag (gilt ab der nächsten Bestellung) */
export async function updateAddress(admin: AdminClient, contractGid: string, address: Address) {
  await withDraft(admin, contractGid, async (draftId) => {
    const r = await admin.graphql<{ subscriptionDraftUpdate: { userErrors: UserError[] } }>(
      DRAFT_UPDATE,
      {
        id: draftId,
        input: {
          deliveryMethod: {
            shipping: {
              address: {
                firstName: address.firstName,
                lastName: address.lastName,
                company: address.company || null,
                address1: address.address1,
                address2: address.address2 || null,
                zip: address.zip,
                city: address.city,
                countryCode: address.countryCode,
              },
            },
          },
        },
      },
    );
    check(r.subscriptionDraftUpdate.userErrors, "Lieferadresse");
  });
}
