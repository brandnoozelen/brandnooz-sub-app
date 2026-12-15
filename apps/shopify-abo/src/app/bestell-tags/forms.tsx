"use client";

import type { OrderTagSettings } from "@bnz-abo/core";
import { useActionForm } from "../use-action-form";
import { saveOrderTagsAction } from "./actions";

const TAGS = [
  ["newCustomer", "Neukunde", "Erste Bestellung des Kunden."],
  ["prime", "Prime", "Kunde mit Prime (Quelle unten)."],
  ["alcohol", "Alkohol", "Kunde hat Alkohol freigeschaltet (Quelle unten)."],
  [
    "subscriber",
    "Abonnent",
    "Abo-Position in der Bestellung, Lieferung eines Abos oder Kunde mit laufendem Abo.",
  ],
  ["gift", "Geschenk", "Geschenk-Abo (Plan oder Vertrag)."],
] as const;

const SOURCES = [
  ["primeSource", "Prime"],
  ["alcoholSource", "Alkohol"],
] as const;

export function OrderTagsForm({ view }: { view: OrderTagSettings }) {
  const { onSubmit, pending, errors } = useActionForm(saveOrderTagsAction);
  return (
    <form onSubmit={onSubmit}>
      <s-stack gap="base">
        <s-checkbox
          name="enabled"
          label="Bestell-Tags setzen"
          details="Aus: Die App ändert keine Tags an Bestellungen (payment-ok für Abo-Bestellungen mit Zahlung beim Anbieter setzt sie trotzdem)."
          checked={view.enabled || undefined}
        />
        {TAGS.map(([name, label, details]) => (
          <s-text-field
            key={name}
            label={`Tag „${label}“`}
            name={name}
            value={view[name]}
            error={errors[name]}
            details={`${details} Leer = Tag aus.`}
          />
        ))}
        {SOURCES.map(([name, label]) => (
          <s-stack key={name} direction="inline" gap="base">
            <s-text-field
              label={`${label}: Kunden-Tag`}
              name={`${name}.customerTag`}
              value={view[name].customerTag}
              error={errors[`${name}.customerTag`]}
            />
            <s-text-field
              label={`${label}: Kunden-Metafeld`}
              name={`${name}.metafield`}
              value={view[name].metafield}
              error={errors[`${name}.metafield`]}
              placeholder="z. B. custom.prime"
              details="Wahr bei true, 1 oder ja. Leer = nur Kunden-Tag."
            />
          </s-stack>
        ))}
        <s-stack direction="inline" justifyContent="end">
          <s-button type="submit" variant="primary" loading={pending || undefined}>
            Speichern
          </s-button>
        </s-stack>
      </s-stack>
    </form>
  );
}
