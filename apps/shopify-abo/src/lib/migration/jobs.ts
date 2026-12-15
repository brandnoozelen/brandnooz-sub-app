import type { MigrationAddress } from "@bnz-abo/core";
import {
  contractLines,
  deleteMigratedContract,
  enqueueJob,
  eq,
  finishUndo,
  markRefCheck,
  markShopifyCreated,
  markShopifyFailed,
  notePaymentMethod,
  pendingShopify,
  plans,
  readMigrationPayload,
  readPaymentRef,
  refsToCheck,
  undoCandidates,
  type BillingProvider,
  type Keyring,
  type MigrationPayload,
  type Tx,
} from "@bnz-abo/db";
import { z } from "zod";
import { ProviderError, type Provider } from "../billing/providers/types";
import { PROPERTY } from "../contracts/properties";
import { INTERVAL } from "../plans/selling-plan";
import type { AdminClient } from "../shopify/admin-api";

/*
 * Umzug (A9), Arbeit im Hintergrund je Importlauf:
 * - migration_shopify: Kunde finden oder anlegen, bei PayPal (Weg A) die Vereinbarung als
 *   Zahlungsart, Vertrag mit `subscriptionContractAtomicCreate`. Jede Position trägt `_bnz_umzug`,
 *   damit eine Wiederholung den schon angelegten Vertrag findet und der Webhook ihn nicht doppelt
 *   übernimmt. Shopify bucht nie selbst ab – die Abbuchung stößt die App nach der Aktivierung an.
 * - migration_refs: Zahlungsreferenzen von Weg B beim Anbieter prüfen (nur lesend).
 * - migration_undo: Verträge in Shopify stornieren und die Abos löschen. Zahlungsarten, Mandate
 *   und Vereinbarungen bleiben unberührt (CLAUDE.md Regel 3).
 * Je Lauf höchstens CHUNK Abos, danach reiht sich der Job selbst wieder ein.
 */

export const MIGRATION_SHOPIFY_JOB = "migration_shopify";
export const MIGRATION_REFS_JOB = "migration_refs";
export const MIGRATION_UNDO_JOB = "migration_undo";

export const migrationPayload = z.object({ batchId: z.uuid() });
export type MigrationJob = z.infer<typeof migrationPayload>;

const CHUNK = 25;

const CUSTOMER = /* GraphQL */ `
  query AboMigrationCustomer($email: String!) {
    customerByIdentifier(identifier: { emailAddress: $email }) {
      id
      subscriptionContracts(first: 50) {
        nodes {
          id
          lines(first: 5) {
            nodes {
              customAttributes {
                key
                value
              }
            }
          }
        }
      }
    }
  }
`;

const CUSTOMER_CREATE = /* GraphQL */ `
  mutation AboMigrationCustomerCreate($input: CustomerInput!) {
    customerCreate(input: $input) {
      customer {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const PAYPAL = /* GraphQL */ `
  mutation AboMigrationPaypal(
    $customerId: ID!
    $billingAgreementId: String!
    $billingAddress: MailingAddressInput
  ) {
    customerPaymentMethodPaypalBillingAgreementCreate(
      customerId: $customerId
      billingAgreementId: $billingAgreementId
      billingAddress: $billingAddress
    ) {
      customerPaymentMethod {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const CONTRACT_CREATE = /* GraphQL */ `
  mutation AboMigrationContract($input: SubscriptionContractAtomicCreateInput!) {
    subscriptionContractAtomicCreate(input: $input) {
      contract {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const CONTRACT_CANCEL = /* GraphQL */ `
  mutation AboMigrationCancel($id: ID!) {
    subscriptionContractCancel(subscriptionContractId: $id) {
      contract {
        id
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

interface UserError {
  field?: string[] | null;
  message: string;
  code?: string | null;
}

/** Fehler, der dieses Abo betrifft (nicht den ganzen Job): als „failed“ vermerken */
class RowError extends Error {}

const errors = (list: UserError[]) => list.map((e) => e.message).join("; ");

export function mailingAddress(a: MigrationAddress) {
  return {
    firstName: a.firstName || undefined,
    lastName: a.lastName || undefined,
    company: a.company || undefined,
    address1: a.address1,
    address2: a.address2 || undefined,
    zip: a.zip,
    city: a.city,
    countryCode: a.countryCode,
  };
}

const decimal = (cents: number) => (cents / 100).toFixed(2);

/** Eingabe für `subscriptionContractAtomicCreate` (ohne Netz, testbar) */
export function contractInput(input: {
  ref: string;
  customerGid: string;
  paymentMethodGid: string | null;
  payload: MigrationPayload;
  terms: { intervalUnit: keyof typeof INTERVAL; intervalCount: number };
  line: { variantGid: string; quantity: number; basePrice: number };
  sellingPlanGid: string | null;
}) {
  const marker = [{ key: PROPERTY.migration, value: input.ref }];
  const interval = INTERVAL[input.terms.intervalUnit];
  return {
    customerId: input.customerGid,
    nextBillingDate: input.payload.nextShipmentAt,
    currencyCode: "EUR",
    contract: {
      status: "ACTIVE",
      ...(input.paymentMethodGid ? { paymentMethodId: input.paymentMethodGid } : {}),
      billingPolicy: { interval, intervalCount: input.terms.intervalCount },
      deliveryPolicy: { interval, intervalCount: input.terms.intervalCount },
      // Bestandspreis der Altplattform enthält den Versand (Entscheidung 47)
      deliveryPrice: "0.00",
      deliveryMethod: { shipping: { address: mailingAddress(input.payload.shipping) } },
      customAttributes: marker,
    },
    lines: [
      {
        line: {
          productVariantId: input.line.variantGid,
          quantity: input.line.quantity,
          currentPrice: decimal(input.line.basePrice),
          ...(input.sellingPlanGid ? { sellingPlanId: input.sellingPlanGid } : {}),
          customAttributes: marker,
        },
      },
    ],
  };
}

async function findOrCreateCustomer(
  admin: AdminClient,
  email: string,
  payload: MigrationPayload,
  ref: string,
): Promise<{ customerGid: string; existingContract: string | null }> {
  const found = await admin.graphql<{
    customerByIdentifier: {
      id: string;
      subscriptionContracts: {
        nodes: {
          id: string;
          lines: { nodes: { customAttributes: { key: string; value: string | null }[] }[] };
        }[];
      };
    } | null;
  }>(CUSTOMER, { email });
  const customer = found.customerByIdentifier;
  if (customer) {
    const existing = customer.subscriptionContracts.nodes.find((c) =>
      c.lines.nodes.some((l) =>
        l.customAttributes.some((a) => a.key === PROPERTY.migration && a.value === ref),
      ),
    );
    return { customerGid: customer.id, existingContract: existing?.id ?? null };
  }
  const created = await admin.graphql<{
    customerCreate: { customer: { id: string } | null; userErrors: UserError[] };
  }>(CUSTOMER_CREATE, {
    input: {
      email,
      firstName: payload.firstName || payload.shipping.firstName || undefined,
      lastName: payload.lastName || payload.shipping.lastName || undefined,
    },
  });
  const id = created.customerCreate.customer?.id;
  if (!id) throw new RowError(`Kunde: ${errors(created.customerCreate.userErrors)}`);
  return { customerGid: id, existingContract: null };
}

/** Abos eines Laufs in Shopify anlegen; Fehler je Abo werden vermerkt, nicht geworfen */
export async function runMigrationShopify(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  job: MigrationJob,
  keyring: Keyring,
): Promise<Record<string, unknown>> {
  const rows = await pendingShopify(tx, job.batchId, CHUNK);
  let created = 0;
  let failed = 0;
  for (const { migration, contract } of rows) {
    const ref = contract.importRef ?? `rails:${migration.legacyId}`;
    try {
      const payload = readMigrationPayload(migration, keyring);
      if (!payload) throw new RowError("Adresse fehlt – bitte die Datei erneut importieren.");
      const { customerGid, existingContract } = await findOrCreateCustomer(
        admin,
        contract.email,
        payload,
        ref,
      );
      let contractGid = existingContract;
      let paymentMethodGid = migration.paymentMethodGid;
      if (!contractGid) {
        if (contract.billingProvider === "shopify" && !paymentMethodGid) {
          if (!payload.paypalAgreementId) throw new RowError("PayPal-Vereinbarung fehlt.");
          const r = await admin.graphql<{
            customerPaymentMethodPaypalBillingAgreementCreate: {
              customerPaymentMethod: { id: string } | null;
              userErrors: UserError[];
            };
          }>(PAYPAL, {
            customerId: customerGid,
            billingAgreementId: payload.paypalAgreementId,
            billingAddress: payload.billing ? mailingAddress(payload.billing) : null,
          });
          const method = r.customerPaymentMethodPaypalBillingAgreementCreate;
          if (!method.customerPaymentMethod)
            throw new RowError(`PayPal von Shopify abgelehnt: ${errors(method.userErrors)}`);
          paymentMethodGid = method.customerPaymentMethod.id;
          await notePaymentMethod(tx, contract.id, paymentMethodGid);
        }
        const [plan] = contract.planId
          ? await tx
              .select({ gid: plans.shopifyPlanGid })
              .from(plans)
              .where(eq(plans.id, contract.planId))
          : [];
        const [line] = await tx
          .select()
          .from(contractLines)
          .where(eq(contractLines.contractId, contract.id));
        if (!line) throw new RowError("Position fehlt.");
        const r = await admin.graphql<{
          subscriptionContractAtomicCreate: {
            contract: { id: string } | null;
            userErrors: UserError[];
          };
        }>(CONTRACT_CREATE, {
          input: contractInput({
            ref,
            customerGid,
            paymentMethodGid,
            payload,
            terms: contract.terms,
            line,
            sellingPlanGid: plan?.gid ?? null,
          }),
        });
        const made = r.subscriptionContractAtomicCreate;
        if (!made.contract) throw new RowError(`Vertrag: ${errors(made.userErrors)}`);
        contractGid = made.contract.id;
      }
      await markShopifyCreated(tx, shopId, contract.id, {
        contractGid,
        customerGid,
        paymentMethodGid,
      });
      created++;
    } catch (error) {
      if (!(error instanceof RowError)) throw error;
      await markShopifyFailed(tx, contract.id, error.message);
      failed++;
    }
  }
  if (rows.length === CHUNK)
    await enqueueJob(tx, {
      shopId,
      type: MIGRATION_SHOPIFY_JOB,
      payload: { batchId: job.batchId },
    });
  return { created, failed, more: rows.length === CHUNK };
}

/** Referenzen von Weg B beim Anbieter prüfen */
export async function runMigrationRefs(
  tx: Tx,
  shopId: string,
  job: MigrationJob,
  keyring: Keyring,
  providerFor: (kind: Exclude<BillingProvider, "shopify">) => Promise<Provider>,
): Promise<Record<string, unknown>> {
  const rows = await refsToCheck(tx, job.batchId, 50);
  let ok = 0;
  let failed = 0;
  for (const { contract } of rows) {
    const ref = readPaymentRef(contract, keyring);
    if (!ref || contract.billingProvider === "shopify") {
      await markRefCheck(tx, contract.id, false, "Keine Zahlungsreferenz");
      failed++;
      continue;
    }
    let provider: Provider;
    try {
      provider = await providerFor(contract.billingProvider);
    } catch (error) {
      // Kein Zugang hinterlegt: alle Abos dieses Anbieters bleiben ungeprüft – Meldung im Job
      throw new ProviderError(
        `Zugang ${contract.billingProvider} fehlt: ${error instanceof Error ? error.message : ""}`,
      );
    }
    const check = await provider.checkReference(ref);
    await markRefCheck(tx, contract.id, check.ok, check.ok ? null : check.reason);
    if (check.ok) ok++;
    else failed++;
  }
  if (rows.length === 50)
    await enqueueJob(tx, { shopId, type: MIGRATION_REFS_JOB, payload: { batchId: job.batchId } });
  return { ok, failed, more: rows.length === 50 };
}

/** Lauf zurücknehmen: Verträge in Shopify stornieren, Abos löschen */
export async function runMigrationUndo(
  admin: AdminClient,
  tx: Tx,
  shopId: string,
  job: MigrationJob,
): Promise<Record<string, unknown>> {
  const rows = await undoCandidates(tx, job.batchId, CHUNK);
  let deleted = 0;
  for (const row of rows) {
    if (row.billingFrom) continue; // aktiviert: nie löschen
    if (row.shopifyContractGid) {
      const r = await admin.graphql<{
        subscriptionContractCancel: { userErrors: UserError[] };
      }>(CONTRACT_CANCEL, { id: row.shopifyContractGid });
      const list = r.subscriptionContractCancel.userErrors.filter(
        (e) => e.code !== "CONTRACT_TERMINATED",
      );
      if (list.length > 0) throw new Error(`Vertrag stornieren: ${errors(list)}`);
    }
    await deleteMigratedContract(tx, row.contractId);
    deleted++;
  }
  const done = await finishUndo(tx, job.batchId);
  if (!done && rows.length > 0)
    await enqueueJob(tx, { shopId, type: MIGRATION_UNDO_JOB, payload: { batchId: job.batchId } });
  return { deleted, done };
}
