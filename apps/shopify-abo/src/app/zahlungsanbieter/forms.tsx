"use client";

import type { ExternalProvider } from "@bnz-abo/db";
import { FIELDS } from "@/lib/billing/providers/credentials";
import { useActionForm } from "../use-action-form";
import { saveProviderAction, saveSepaLeadAction, testProviderAction } from "./actions";

export interface ProviderView {
  provider: ExternalProvider;
  saved: boolean;
  sandbox: boolean;
  /** Nicht geheime Felder zum Vorbelegen */
  values: Record<string, string>;
}

export function ProviderForm({ view }: { view: ProviderView }) {
  const { onSubmit, pending, errors } = useActionForm(saveProviderAction);
  const test = useActionForm(testProviderAction, () => {});
  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="provider" value={view.provider} />
      <s-stack gap="base">
        {FIELDS[view.provider].map((f) => (
          <s-text-field
            key={f.name}
            label={f.label}
            name={f.name}
            value={f.secret ? "" : (view.values[f.name] ?? "")}
            placeholder={
              f.secret && view.saved ? "gespeichert – leer lassen, um ihn zu behalten" : undefined
            }
            details={f.details}
            error={errors[f.name]}
            autocomplete="off"
          />
        ))}
        <s-checkbox
          name="sandbox"
          value="1"
          label="Testumgebung (Sandbox)"
          details="Ohne Haken bucht die App echt ab."
          checked={view.sandbox || undefined}
        />
        <s-stack direction="inline" gap="base" justifyContent="end">
          {view.saved && (
            <s-button
              loading={test.pending || undefined}
              onClick={() => {
                const data = new FormData();
                data.set("provider", view.provider);
                test.run(data);
              }}
            >
              Verbindung testen
            </s-button>
          )}
          <s-button type="submit" variant="primary" loading={pending || undefined}>
            Speichern
          </s-button>
        </s-stack>
      </s-stack>
    </form>
  );
}

export function SepaLeadForm({ days }: { days: number }) {
  const { onSubmit, pending, errors } = useActionForm(saveSepaLeadAction);
  return (
    <form onSubmit={onSubmit}>
      <s-stack gap="base">
        <s-text-field
          label="SEPA-Vorlauf in Tagen"
          name="sepaLeadDays"
          value={String(days)}
          error={errors.sepaLeadDays}
          details="So viele Tage vor dem Termin legt die App die Lastschrift bei GoCardless an (Einzug am Termin). 2 bis 14 Tage."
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
