"use client";

import { useState, useTransition, type FormEvent } from "react";
import type { PickedResource } from "@/polaris";
import type { PlanProductTarget } from "@/lib/plans/plan-form";
import { savePlan } from "./actions";
import { submitWithToken } from "../submit";

const DISCOUNT_OPTIONS = [
  ["none", "Kein Rabatt"],
  ["percent", "Prozent"],
  ["amount", "Betrag je Stück"],
  ["fixed", "Festpreis je Stück"],
] as const;

const UNIT_OPTIONS = [
  ["day", "Tage"],
  ["week", "Wochen"],
  ["month", "Monate"],
  ["year", "Jahre"],
] as const;

const STEP_ROWS = 3;

interface Props {
  planId: string | null;
  values: Record<string, string>;
  active: boolean;
  isGift: boolean;
  products: PlanProductTarget[];
  sync?: { syncedAt: string | null; error: string | null; inShopify: boolean };
}

const targetKey = (t: PlanProductTarget) => ("productGid" in t ? t.productGid : t.variantGid);

/** Ausgewählte Produkte: ganze Produkte, wenn alle Varianten gewählt sind, sonst einzelne Varianten */
function toTargets(picked: PickedResource[]): PlanProductTarget[] {
  return picked.flatMap((p): PlanProductTarget[] => {
    const title = p.title ?? "";
    const variants = p.variants ?? [];
    if (
      variants.length === 0 ||
      p.totalVariants === undefined ||
      variants.length >= p.totalVariants
    )
      return [{ productGid: p.id, title }];
    return variants.map((v) => ({ variantGid: v.id, title: `${title} – ${v.title ?? ""}` }));
  });
}

/** Formular für einen Abo-Plan. Die Felder heißen wie in `parsePlanForm`. */
export function PlanEditor({ planId, values: v, active, isGift, products, sync }: Props) {
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState(products);
  const [gift, setGift] = useState({ id: v.giftVariantId ?? "", title: v.giftTitle ?? "" });
  const [giftPlan, setGiftPlan] = useState(isGift);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    start(async () => {
      const result = await submitWithToken(savePlan, formData);
      setErrors(result.ok ? {} : (result.fieldErrors ?? {}));
      if (result.ok && !planId && result.id) window.location.assign(`/plaene/${result.id}`);
    });
  }

  async function pickProducts() {
    const picked = await window.shopify?.resourcePicker({
      type: "product",
      multiple: true,
      action: "select",
    });
    if (!picked) return;
    setTargets((current) => {
      const seen = new Set(current.map(targetKey));
      return [...current, ...toTargets(picked).filter((t) => !seen.has(targetKey(t)))];
    });
  }

  async function pickGift() {
    const picked = await window.shopify?.resourcePicker({ type: "variant", multiple: false });
    const variant = picked?.[0];
    if (!variant) return;
    setGift({
      id: variant.id,
      title: variant.displayName ?? `${variant.product?.title ?? ""} – ${variant.title ?? ""}`,
    });
  }

  const messages = [...new Set(Object.values(errors))];

  return (
    <s-page heading={planId ? v.name || "Plan" : "Neuer Plan"}>
      <s-link slot="breadcrumb-actions" href="/plaene">
        Abo-Pläne
      </s-link>
      <form onSubmit={onSubmit}>
        <input type="hidden" name="planId" value={planId ?? ""} />
        <input type="hidden" name="products" value={JSON.stringify(targets)} />
        <input type="hidden" name="giftVariantId" value={gift.id} />
        <input type="hidden" name="giftTitle" value={gift.title} />

        <s-stack gap="base">
          {messages.length > 0 && (
            <s-banner tone="critical" heading="Plan nicht gespeichert">
              {messages.map((m) => (
                <s-paragraph key={m}>{m}</s-paragraph>
              ))}
            </s-banner>
          )}
          {sync?.error && (
            <s-banner tone="warning" heading="Übertragung nach Shopify fehlgeschlagen">
              <s-paragraph>{sync.error}</s-paragraph>
              <s-paragraph>Wird automatisch wiederholt; Speichern stößt sie neu an.</s-paragraph>
            </s-banner>
          )}

          <s-section heading="Allgemein">
            <s-stack gap="base">
              <s-text-field
                label="Name"
                name="name"
                value={v.name ?? ""}
                error={errors.name}
                details="So heißt die Kaufoption im Checkout, z. B. „Monatlich“."
              />
              <s-checkbox
                name="active"
                value="1"
                label="Aktiv"
                details="Inaktive Pläne sind im Shop nicht kaufbar; bestehende Abos laufen weiter."
                checked={active}
              />
              <s-checkbox
                name="isGift"
                value="1"
                label="Geschenk-Abo"
                details="Endet nach dem Prepaid-Block."
                checked={isGift}
                onChange={(e) =>
                  setGiftPlan((e.currentTarget as unknown as { checked: boolean }).checked)
                }
              />
            </s-stack>
          </s-section>

          <s-section heading="Rhythmus">
            <s-stack gap="base">
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-text-field
                  label="Feste Termine im Monat"
                  name="fixedDays"
                  value={v.fixedDays ?? ""}
                  error={errors.fixedDays ?? errors.fixed}
                  details="Tage 1–28, z. B. 21. Leer = Intervall."
                />
                <s-text-field
                  label="Bestellschluss (Tage vorher)"
                  name="fixedCutoff"
                  value={v.fixedCutoff ?? ""}
                />
              </s-grid>
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-text-field
                  label="Intervall"
                  name="intervalCount"
                  value={v.intervalCount ?? ""}
                  error={errors.intervalCount}
                  details="Nur ohne feste Termine (die liefern monatlich)."
                />
                <s-select label="Einheit" name="intervalUnit" value={v.intervalUnit ?? "month"}>
                  {UNIT_OPTIONS.map(([value, label]) => (
                    <s-option key={value} value={value}>
                      {label}
                    </s-option>
                  ))}
                </s-select>
              </s-grid>
            </s-stack>
          </s-section>

          <s-section heading="Laufzeit">
            <s-stack gap="base">
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-text-field
                  label="Mindestlaufzeit (Lieferungen)"
                  name="minDeliveries"
                  value={v.minDeliveries ?? ""}
                  error={errors.minDeliveries}
                />
                <s-text-field
                  label="Endet nach (Lieferungen)"
                  name="maxDeliveries"
                  value={v.maxDeliveries ?? ""}
                  error={errors.maxDeliveries}
                  details="Leer = unbegrenzt."
                />
              </s-grid>
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-text-field
                  label="Prepaid (Lieferungen im Voraus)"
                  name="prepaidDeliveries"
                  value={v.prepaidDeliveries ?? ""}
                  error={errors.prepaidDeliveries ?? errors.prepaid}
                  details="Leer = jede Lieferung einzeln."
                />
                <s-select
                  label="Nach dem Prepaid-Block"
                  name="prepaidAfter"
                  value={giftPlan ? "end" : (v.prepaidAfter ?? "end")}
                  disabled={giftPlan || undefined}
                >
                  <s-option value="continue">Monatlich weiter</s-option>
                  <s-option value="end">Endet</s-option>
                </s-select>
              </s-grid>
              <s-text-field
                label="Pausen je Kalenderjahr"
                name="pauseLimitPerYear"
                value={v.pauseLimitPerYear ?? ""}
                error={errors.pauseLimitPerYear}
                details="Leer = unbegrenzt, 0 = keine Pause."
              />
            </s-stack>
          </s-section>

          <s-section heading="Preis">
            <s-stack gap="base">
              <s-paragraph>
                Der Preis kommt von der Variante in Shopify. Shopify erlaubt zwei Preisstufen:
                Grundrabatt plus eine Staffel oder Probezeit.
              </s-paragraph>
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-select label="Grundrabatt" name="discountType" value={v.discountType ?? "none"}>
                  {DISCOUNT_OPTIONS.map(([value, label]) => (
                    <s-option key={value} value={value}>
                      {label}
                    </s-option>
                  ))}
                </s-select>
                <s-text-field
                  label="Wert"
                  name="discountValue"
                  value={v.discountValue ?? ""}
                  error={errors.discount}
                  details="Prozent als ganze Zahl, Beträge wie 2,50."
                />
              </s-grid>
              <s-heading>Staffel</s-heading>
              {Array.from({ length: STEP_ROWS }, (_, i) => (
                <s-grid key={i} gridTemplateColumns="1fr 1fr 1fr" gap="base">
                  <s-text-field
                    label="Ab Lieferung"
                    name={`stepFrom${i}`}
                    value={v[`stepFrom${i}`] ?? ""}
                  />
                  <s-select
                    label="Rabatt"
                    name={`stepType${i}`}
                    value={v[`stepType${i}`] ?? "none"}
                  >
                    {DISCOUNT_OPTIONS.map(([value, label]) => (
                      <s-option key={value} value={value}>
                        {label}
                      </s-option>
                    ))}
                  </s-select>
                  <s-text-field
                    label="Wert"
                    name={`stepValue${i}`}
                    value={v[`stepValue${i}`] ?? ""}
                  />
                </s-grid>
              ))}
              {errors.discountSteps && <s-text tone="critical">{errors.discountSteps}</s-text>}
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-text-field
                  label="Probezeit (Tage)"
                  name="trialDays"
                  value={v.trialDays ?? ""}
                  error={errors.trial}
                  details="Leer = keine Probezeit."
                />
                <s-text-field
                  label="Rabatt in der Probezeit (%)"
                  name="trialPercent"
                  value={v.trialPercent ?? ""}
                  details="Leer = gratis."
                />
              </s-grid>
            </s-stack>
          </s-section>

          <s-section heading="Gratis-Artikel">
            <s-stack gap="base">
              <s-stack direction="inline" gap="base" alignItems="center">
                <s-text>{gift.id ? gift.title || gift.id : "Kein Gratis-Artikel"}</s-text>
                <s-button onClick={() => void pickGift()}>Variante wählen</s-button>
                {gift.id && (
                  <s-button variant="tertiary" onClick={() => setGift({ id: "", title: "" })}>
                    Entfernen
                  </s-button>
                )}
              </s-stack>
              {errors.gift && <s-text tone="critical">{errors.gift}</s-text>}
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-text-field label="Menge" name="giftQuantity" value={v.giftQuantity ?? "1"} />
                <s-text-field
                  label="Zur Lieferung"
                  name="giftDelivery"
                  value={v.giftDelivery ?? "1"}
                  details="1 = mit der ersten Bestellung."
                />
              </s-grid>
            </s-stack>
          </s-section>

          <s-section heading="Produkte">
            <s-stack gap="base">
              <s-paragraph>An diesen Produkten wird der Plan im Shop angeboten.</s-paragraph>
              {targets.length === 0 ? (
                <s-text tone="caution">Noch kein Produkt – der Plan ist nicht kaufbar.</s-text>
              ) : (
                <s-stack gap="small-200">
                  {targets.map((t) => (
                    <s-stack
                      key={targetKey(t)}
                      direction="inline"
                      gap="base"
                      alignItems="center"
                      justifyContent="space-between"
                    >
                      <s-text>
                        {t.title || targetKey(t)}
                        {"variantGid" in t ? " (Variante)" : ""}
                      </s-text>
                      <s-button
                        variant="tertiary"
                        onClick={() =>
                          setTargets((cur) => cur.filter((x) => targetKey(x) !== targetKey(t)))
                        }
                      >
                        Entfernen
                      </s-button>
                    </s-stack>
                  ))}
                </s-stack>
              )}
              {errors.products && <s-text tone="critical">{errors.products}</s-text>}
              <s-button onClick={() => void pickProducts()}>Produkte wählen</s-button>
            </s-stack>
          </s-section>

          {sync && (
            <s-section heading="Shopify">
              <s-paragraph>
                {sync.syncedAt
                  ? `Zuletzt übertragen: ${new Date(sync.syncedAt).toLocaleString("de-DE")}`
                  : sync.inShopify
                    ? "Änderungen werden übertragen."
                    : "Noch nicht übertragen."}
              </s-paragraph>
            </s-section>
          )}

          <s-stack direction="inline" justifyContent="end">
            <s-button variant="primary" type="submit" loading={pending || undefined}>
              Speichern
            </s-button>
          </s-stack>
        </s-stack>
      </form>
    </s-page>
  );
}
