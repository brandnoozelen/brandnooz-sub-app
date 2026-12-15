import type { PlanTerms } from "@bnz-abo/core";
import { describe, expect, it } from "vitest";
import type { AdminClient } from "../shopify/admin-api";
import {
  deliveryPrice,
  interpretAttempt,
  needsNewPaymentMethod,
  needsPrepaidSwitch,
  sendPaymentUpdateEmail,
  setShopifyStatus,
} from "./shopify-billing";

/** Admin-Client, der je Aufruf die nächste Antwort liefert und die Aufrufe mitschreibt */
function fakeAdmin(
  responses: unknown[],
): AdminClient & { calls: { query: string; vars: unknown }[] } {
  const calls: { query: string; vars: unknown }[] = [];
  return {
    calls,
    graphql: <T>(query: string, vars?: Record<string, unknown>) => {
      calls.push({ query, vars });
      return Promise.resolve(responses.shift() as T);
    },
  };
}

const attempt = (state: unknown) => ({
  id: "gid://shopify/SubscriptionBillingAttempt/1",
  idempotencyKey: "k",
  state: state as never,
});

describe("Ergebnis eines Billing Attempts", () => {
  it("Erfolg mit Bestellung", () => {
    expect(
      interpretAttempt(
        attempt({
          __typename: "SubscriptionBillingAttemptSuccessState",
          order: { id: "gid://shopify/Order/9" },
        }),
      ),
    ).toEqual({ kind: "success", orderGid: "gid://shopify/Order/9" });
  });

  it("abgelehnt mit Code und deutschem Grund", () => {
    expect(
      interpretAttempt(
        attempt({
          __typename: "SubscriptionBillingAttemptFailedState",
          error: {
            __typename: "SubscriptionBillingAttemptPaymentError",
            code: "INSUFFICIENT_FUNDS",
          },
        }),
      ),
    ).toEqual({ kind: "failed", code: "INSUFFICIENT_FUNDS", reason: "Konto nicht gedeckt" });
    expect(
      interpretAttempt(
        attempt({ __typename: "SubscriptionBillingAttemptFailedState", error: null }),
      ),
    ).toMatchObject({ kind: "failed", code: null });
  });

  it("Bestätigung durch den Kunden nötig zählt als Fehlversuch; läuft noch = pending", () => {
    expect(
      interpretAttempt(attempt({ __typename: "SubscriptionBillingAttemptActionRequiredState" })),
    ).toMatchObject({
      kind: "failed",
      code: "ACTION_REQUIRED",
    });
    expect(
      interpretAttempt(attempt({ __typename: "SubscriptionBillingAttemptPendingState" })),
    ).toEqual({
      kind: "pending",
    });
    expect(interpretAttempt(attempt(null))).toEqual({ kind: "pending" });
  });

  it("Update-Mail nur bei Problemen mit der Zahlungsart", () => {
    expect(needsNewPaymentMethod("EXPIRED_CARD")).toBe(true);
    expect(needsNewPaymentMethod("ACTION_REQUIRED")).toBe(true);
    expect(needsNewPaymentMethod("INSUFFICIENT_FUNDS")).toBe(false);
    expect(needsNewPaymentMethod("INSUFFICIENT_INVENTORY")).toBe(false);
    expect(needsNewPaymentMethod(null)).toBe(false);
  });
});

describe("Prepaid nach dem Block", () => {
  const terms: PlanTerms = {
    name: "Prepaid 3 Monate",
    intervalUnit: "month",
    intervalCount: 1,
    discount: { type: "percent", value: 10 },
    discountSteps: [],
    minDeliveries: null,
    maxDeliveries: null,
    setupFee: 0,
    minOrderValue: null,
    shipping: "normal",
    fixed: { days: [21], cutoffDays: 0 },
    prepaid: { deliveries: 3, after: "continue" },
  };
  const ctx = (
    over: { cycle?: number; switched?: Date | null; after?: "end" | "continue" } = {},
  ) => ({
    contract: {
      terms: { ...terms, prepaid: { deliveries: 3, after: over.after ?? "continue" } },
      prepaidThrough: 3,
      prepaidSwitchedAt: over.switched ?? null,
    } as never,
    cycle: { cycle: over.cycle ?? 4 } as never,
  });

  it("umstellen genau bei der ersten Abbuchung nach dem Block, nur einmal, nur „weiter“", () => {
    expect(needsPrepaidSwitch(ctx())).toBe(true);
    expect(needsPrepaidSwitch(ctx({ cycle: 3 }))).toBe(false);
    expect(needsPrepaidSwitch(ctx({ switched: new Date() }))).toBe(false);
    expect(needsPrepaidSwitch(ctx({ after: "end" }))).toBe(false);
  });

  it("Preis je Lieferung mit Rabatt als Dezimalzahl", () => {
    expect(deliveryPrice(1999, terms, 4, 1)).toBe("17.99");
  });
});

describe("Status und Update-Mail in Shopify", () => {
  it("pausieren; schon beendeter Vertrag ist kein Fehler", async () => {
    const ok = fakeAdmin([{ subscriptionContractPause: { userErrors: [] } }]);
    expect(await setShopifyStatus(ok, "gid://shopify/SubscriptionContract/1", "pause")).toEqual({
      done: true,
    });
    expect(ok.calls[0]!.query).toContain("subscriptionContractPause(subscriptionContractId: $id)");

    const ended = fakeAdmin([
      {
        subscriptionContractCancel: { userErrors: [{ code: "CONTRACT_TERMINATED", message: "x" }] },
      },
    ]);
    expect(
      await setShopifyStatus(ended, "gid://shopify/SubscriptionContract/1", "cancel"),
    ).toMatchObject({
      done: false,
    });

    const bad = fakeAdmin([
      { subscriptionContractFail: { userErrors: [{ code: "INVALID", message: "Nein" }] } },
    ]);
    await expect(
      setShopifyStatus(bad, "gid://shopify/SubscriptionContract/1", "fail"),
    ).rejects.toThrow("Nein");
  });

  it("Update-Mail an die Zahlungsart des Vertrags; ohne Zahlungsart nichts", async () => {
    const admin = fakeAdmin([
      {
        subscriptionContract: {
          customerPaymentMethod: { id: "gid://shopify/CustomerPaymentMethod/7" },
        },
      },
      { customerPaymentMethodSendUpdateEmail: { userErrors: [] } },
    ]);
    expect(await sendPaymentUpdateEmail(admin, "gid://shopify/SubscriptionContract/1")).toEqual({
      sent: true,
    });
    expect(admin.calls[1]!.vars).toEqual({ id: "gid://shopify/CustomerPaymentMethod/7" });

    const none = fakeAdmin([{ subscriptionContract: { customerPaymentMethod: null } }]);
    expect(
      await sendPaymentUpdateEmail(none, "gid://shopify/SubscriptionContract/1"),
    ).toMatchObject({ sent: false });
  });
});
