"use client";

import type { CoolSettings } from "@bnz-abo/core";
import { useState } from "react";
import { useActionForm } from "../use-action-form";
import { retryVouchersAction, saveCoolPackagesAction, saveCoolSettingsAction } from "./actions";

const euro = (cent: number | null) =>
  cent === null ? "" : (cent / 100).toFixed(2).replace(".", ",");

/** Einstellungen der Cool-Gutscheine; Kollektion über den Resource Picker */
export function CoolSettingsForm({
  view,
  collectionTitle,
}: {
  view: CoolSettings;
  collectionTitle: string | null;
}) {
  const { onSubmit, pending, errors } = useActionForm(saveCoolSettingsAction);
  const [collection, setCollection] = useState({
    id: view.collectionGid ?? "",
    title: collectionTitle ?? view.collectionGid ?? "",
  });

  async function pickCollection() {
    const picked = await window.shopify?.resourcePicker({ type: "collection", multiple: false });
    const c = picked?.[0];
    if (c) setCollection({ id: c.id, title: c.title ?? c.id });
  }

  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="collectionGid" value={collection.id} />
      <s-stack gap="base">
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-text>
            {collection.title ? `Kollektion: ${collection.title}` : "Keine Kollektion gewählt"}
          </s-text>
          <s-button onClick={pickCollection}>Kollektion wählen</s-button>
        </s-stack>
        {errors.collectionGid ? <s-text tone="critical">{errors.collectionGid}</s-text> : null}
        <s-text-field
          label="Wert je Gutschein (€)"
          name="voucherValue"
          value={euro(view.voucherValue)}
          error={errors.voucherValue}
          details="Gilt nur auf Produkte der Kollektion, einmal einlösbar, nur für den Käufer."
        />
        <s-text-field
          label="Gültig (Jahre ab Kauf)"
          name="validityYears"
          value={String(view.validityYears)}
          error={errors.validityYears}
        />
        <s-text-field
          label="Code beginnt mit"
          name="prefix"
          value={view.prefix}
          error={errors.prefix}
          details="Codes sehen so aus: COOL-ABCD-EFGH."
        />
        <s-checkbox
          name="combinesWithProduct"
          label="Mit anderen Produktrabatten kombinierbar (nötig für mehrere Gutscheine in einer Bestellung)"
          checked={view.combinesWithProduct || undefined}
        />
        <s-checkbox
          name="combinesWithOrder"
          label="Mit Bestellrabatten kombinierbar"
          checked={view.combinesWithOrder || undefined}
        />
        <s-checkbox
          name="combinesWithShipping"
          label="Mit Versandrabatten kombinierbar"
          checked={view.combinesWithShipping || undefined}
        />
        <s-stack direction="inline" justifyContent="end">
          <s-button type="submit" variant="primary" loading={pending || undefined}>
            Speichern
          </s-button>
        </s-stack>
      </s-stack>
    </form>
  );
}

export interface PackageView {
  variantGid: string;
  title: string;
  vouchers: number;
}

/** Cool-Pakete: welche Variante wie viele Gutscheine bringt */
export function CoolPackagesForm({ view }: { view: PackageView[] }) {
  const { onSubmit, pending, errors } = useActionForm(saveCoolPackagesAction);
  const [list, setList] = useState(view);

  async function addVariants() {
    const picked = await window.shopify?.resourcePicker({ type: "variant", multiple: true });
    if (!picked) return;
    setList((current) => {
      const seen = new Set(current.map((p) => p.variantGid));
      const added = picked
        .filter((v) => !seen.has(v.id))
        .map((v) => ({
          variantGid: v.id,
          title: v.displayName ?? `${v.product?.title ?? ""} – ${v.title ?? ""}`,
          vouchers: 1,
        }));
      return [...current, ...added];
    });
  }

  const setVouchers = (variantGid: string, value: string) =>
    setList((current) =>
      current.map((p) => (p.variantGid === variantGid ? { ...p, vouchers: Number(value) } : p)),
    );

  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="packages" value={JSON.stringify(list)} />
      <s-stack gap="base">
        {list.length === 0 ? <s-paragraph>Noch keine Cool-Pakete.</s-paragraph> : null}
        {list.map((p) => (
          <s-stack key={p.variantGid} direction="inline" gap="base" alignItems="end">
            <s-text>{p.title}</s-text>
            <s-number-field
              label="Gutscheine"
              value={String(p.vouchers)}
              min={1}
              max={12}
              onChange={(e) =>
                setVouchers(p.variantGid, (e.currentTarget as unknown as { value: string }).value)
              }
            />
            <s-button
              variant="tertiary"
              onClick={() => setList((c) => c.filter((x) => x.variantGid !== p.variantGid))}
            >
              Entfernen
            </s-button>
          </s-stack>
        ))}
        {errors.packages ? <s-text tone="critical">{errors.packages}</s-text> : null}
        <s-stack direction="inline" gap="small-200" justifyContent="end">
          <s-button onClick={addVariants}>Varianten hinzufügen</s-button>
          <s-button type="submit" variant="primary" loading={pending || undefined}>
            Speichern
          </s-button>
        </s-stack>
      </s-stack>
    </form>
  );
}

/** Alle offenen und fehlgeschlagenen Gutscheine erneut anlegen */
export function RetryVouchersButton() {
  const { onSubmit, pending } = useActionForm(retryVouchersAction);
  return (
    <form onSubmit={onSubmit}>
      <s-button type="submit" loading={pending || undefined}>
        Erneut versuchen
      </s-button>
    </form>
  );
}
