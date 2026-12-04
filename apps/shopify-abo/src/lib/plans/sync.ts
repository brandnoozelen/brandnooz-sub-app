import type { PlanTerms } from "@bnz-abo/core";
import type { AdminClient } from "../shopify/admin-api";
import { sellingPlanIssues, toSellingPlanInput } from "./selling-plan";

/*
 * Plan → Shopify übertragen (Job „plan_sync“). Legt die Selling-Plan-Gruppe an oder ändert sie und
 * gleicht die zugeordneten Produkte/Varianten ab. Idempotent: mehrfach ausführen ändert nichts.
 */

interface UserError {
  field?: string[] | null;
  message: string;
}

export class PlanSyncError extends Error {}

function check(errors: UserError[] | undefined, what: string): void {
  if (errors && errors.length > 0)
    throw new PlanSyncError(`${what}: ${errors.map((e) => e.message).join("; ")}`);
}

const CREATE = /* GraphQL */ `
  mutation PlanCreate($input: SellingPlanGroupInput!, $resources: SellingPlanGroupResourceInput) {
    sellingPlanGroupCreate(input: $input, resources: $resources) {
      sellingPlanGroup {
        id
        sellingPlans(first: 1) {
          nodes {
            id
          }
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;
const UPDATE = /* GraphQL */ `
  mutation PlanUpdate($id: ID!, $input: SellingPlanGroupInput!) {
    sellingPlanGroupUpdate(id: $id, input: $input) {
      sellingPlanGroup {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;
const CURRENT = /* GraphQL */ `
  query PlanResources($id: ID!) {
    sellingPlanGroup(id: $id) {
      products(first: 250) {
        nodes {
          id
        }
      }
      productVariants(first: 250) {
        nodes {
          id
        }
      }
    }
  }
`;
const ADD_PRODUCTS = /* GraphQL */ `
  mutation AddProducts($id: ID!, $ids: [ID!]!) {
    sellingPlanGroupAddProducts(id: $id, productIds: $ids) {
      userErrors {
        field
        message
      }
    }
  }
`;
const REMOVE_PRODUCTS = /* GraphQL */ `
  mutation RemoveProducts($id: ID!, $ids: [ID!]!) {
    sellingPlanGroupRemoveProducts(id: $id, productIds: $ids) {
      userErrors {
        field
        message
      }
    }
  }
`;
const ADD_VARIANTS = /* GraphQL */ `
  mutation AddVariants($id: ID!, $ids: [ID!]!) {
    sellingPlanGroupAddProductVariants(id: $id, productVariantIds: $ids) {
      userErrors {
        field
        message
      }
    }
  }
`;
const REMOVE_VARIANTS = /* GraphQL */ `
  mutation RemoveVariants($id: ID!, $ids: [ID!]!) {
    sellingPlanGroupRemoveProductVariants(id: $id, productVariantIds: $ids) {
      userErrors {
        field
        message
      }
    }
  }
`;

export interface PlanForSync {
  id: string;
  terms: PlanTerms;
  position: number;
  shopifyGroupGid: string | null;
  shopifyPlanGid: string | null;
  productGids: string[];
  variantGids: string[];
}

export async function syncPlan(
  admin: AdminClient,
  plan: PlanForSync,
): Promise<{ groupGid: string; planGid: string }> {
  const issues = sellingPlanIssues(plan.terms);
  if (issues.length > 0) throw new PlanSyncError(issues.map((i) => i.message).join(" "));
  const sellingPlan = toSellingPlanInput(plan.terms);
  const group = {
    name: plan.terms.name,
    merchantCode: `bnz-abo-${plan.id}`,
    options: ["Abo"],
    position: plan.position,
  };

  if (!plan.shopifyGroupGid || !plan.shopifyPlanGid) {
    const r = await admin.graphql<{
      sellingPlanGroupCreate: {
        sellingPlanGroup: { id: string; sellingPlans: { nodes: { id: string }[] } } | null;
        userErrors: UserError[];
      };
    }>(CREATE, {
      input: { ...group, sellingPlansToCreate: [sellingPlan] },
      resources: { productIds: plan.productGids, productVariantIds: plan.variantGids },
    });
    check(r.sellingPlanGroupCreate.userErrors, "Anlegen");
    const created = r.sellingPlanGroupCreate.sellingPlanGroup;
    const planGid = created?.sellingPlans.nodes[0]?.id;
    if (!created || !planGid) throw new PlanSyncError("Anlegen: keine ID zurück");
    return { groupGid: created.id, planGid };
  }

  const groupGid = plan.shopifyGroupGid;
  const u = await admin.graphql<{ sellingPlanGroupUpdate: { userErrors: UserError[] } }>(UPDATE, {
    id: groupGid,
    input: { ...group, sellingPlansToUpdate: [{ id: plan.shopifyPlanGid, ...sellingPlan }] },
  });
  check(u.sellingPlanGroupUpdate.userErrors, "Ändern");

  const current = await admin.graphql<{
    sellingPlanGroup: {
      products: { nodes: { id: string }[] };
      productVariants: { nodes: { id: string }[] };
    } | null;
  }>(CURRENT, { id: groupGid });
  if (!current.sellingPlanGroup) throw new PlanSyncError("Gruppe in Shopify nicht gefunden");
  await reconcile(
    admin,
    groupGid,
    current.sellingPlanGroup.products.nodes.map((n) => n.id),
    plan.productGids,
    ADD_PRODUCTS,
    REMOVE_PRODUCTS,
  );
  await reconcile(
    admin,
    groupGid,
    current.sellingPlanGroup.productVariants.nodes.map((n) => n.id),
    plan.variantGids,
    ADD_VARIANTS,
    REMOVE_VARIANTS,
  );
  return { groupGid, planGid: plan.shopifyPlanGid };
}

async function reconcile(
  admin: AdminClient,
  id: string,
  have: string[],
  want: string[],
  addMutation: string,
  removeMutation: string,
): Promise<void> {
  const add = want.filter((g) => !have.includes(g));
  const remove = have.filter((g) => !want.includes(g));
  for (const [mutation, ids, what] of [
    [addMutation, add, "Zuordnen"],
    [removeMutation, remove, "Entfernen"],
  ] as const) {
    if (ids.length === 0) continue;
    const r = await admin.graphql<Record<string, { userErrors: UserError[] }>>(mutation, {
      id,
      ids,
    });
    check(Object.values(r)[0]?.userErrors, what);
  }
}
