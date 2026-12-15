"use client";

import { CUSTOMER_ACTIONS } from "@bnz-abo/core";
import { PORTAL_ACTIONS } from "@/lib/portal/settings-form";
import { useActionForm } from "../use-action-form";
import { savePortalSettingsAction } from "./actions";

export interface PortalSettingsView {
  pauseLimitPerYear: number;
  pauseNote: string;
  alertEmail: string;
  actions: string[];
}

export function PortalSettingsForm({ view }: { view: PortalSettingsView }) {
  const { onSubmit, pending, errors } = useActionForm(savePortalSettingsAction);
  return (
    <form onSubmit={onSubmit}>
      <s-stack gap="base">
        {PORTAL_ACTIONS.map((action) => (
          <s-checkbox
            key={action}
            name="actions"
            value={action}
            label={CUSTOMER_ACTIONS[action]}
            checked={view.actions.includes(action) || undefined}
          />
        ))}
        <s-text-field
          label="Pausen je Kalenderjahr"
          name="pauseLimitPerYear"
          value={String(view.pauseLimitPerYear)}
          error={errors.pauseLimitPerYear}
          details="Eine Pause verschiebt die nächste Box um einen Takt. Zähler beginnt am 1. Januar neu; 0 = keine Pause."
        />
        <s-text-area
          label="Hinweis unter „Pausieren“"
          name="pauseNote"
          value={view.pauseNote}
          error={errors.pauseNote}
          details="Optional, z. B. was mit der Ausgabe des ausgelassenen Monats passiert."
        />
        <s-text-field
          label="E-Mail für Hinweise an Brandnooz"
          name="alertEmail"
          value={view.alertEmail}
          error={errors.alertEmail}
          details="Bekommt Kündigungen, DSGVO-Auskünfte und Warnungen. Leer = keine Mails."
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
