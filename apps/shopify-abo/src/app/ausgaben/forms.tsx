"use client";

import { HOLIDAY_REGIONS, type Edition } from "@bnz-abo/core";
import type { StartSettings } from "@/lib/editions/form";
import { useActionForm } from "../use-action-form";
import {
  createDefaultEditions,
  deleteEditionAction,
  saveEditionAction,
  saveStartSettings,
} from "./actions";

/** Ausgabe anlegen oder ändern (Monat bestimmt, welche) */
export function EditionForm({ edition, isNew }: { edition: Edition; isNew: boolean }) {
  const { onSubmit, pending, errors } = useActionForm(saveEditionAction, () =>
    window.location.assign("/ausgaben"),
  );
  return (
    <form onSubmit={onSubmit}>
      <s-stack gap="base">
        <s-grid gridTemplateColumns="1fr 2fr" gap="base">
          <s-text-field
            label="Monat (JJJJ-MM)"
            name="month"
            value={edition.month}
            error={errors.month}
            readOnly={!isNew || undefined}
          />
          <s-text-field label="Name" name="title" value={edition.title} error={errors.title} />
        </s-grid>
        <s-grid gridTemplateColumns="1fr 1fr" gap="base">
          <s-date-field
            label="Im Verkauf ab"
            name="saleFrom"
            value={edition.saleFrom}
            error={errors.saleFrom}
          />
          <s-date-field
            label="Im Verkauf bis einschließlich"
            name="saleUntil"
            value={edition.saleUntil}
            error={errors.saleUntil}
          />
        </s-grid>
        <s-text-field
          label="Hinweis zur Lieferzeit"
          name="deliveryNote"
          value={edition.deliveryNote}
          error={errors.deliveryNote}
          details="Steht im Produkt-Block unter der Ausgabe, z. B. „Versand ab 25. Februar“."
        />
        <s-stack direction="inline" gap="base" justifyContent="end">
          {!isNew && (
            <s-button href="/ausgaben" variant="tertiary">
              Abbrechen
            </s-button>
          )}
          <s-button type="submit" variant="primary" loading={pending || undefined}>
            {isNew ? "Ausgabe anlegen" : "Speichern"}
          </s-button>
        </s-stack>
      </s-stack>
    </form>
  );
}

export function DefaultEditionsButton() {
  const { run, pending } = useActionForm(createDefaultEditions);
  return (
    <s-button loading={pending || undefined} onClick={() => run(new FormData())}>
      Nächste Monate nach Vorgabe anlegen
    </s-button>
  );
}

export function DeleteEditionButton({ month }: { month: string }) {
  const { run, pending } = useActionForm(deleteEditionAction);
  return (
    <s-button
      variant="tertiary"
      tone="critical"
      loading={pending || undefined}
      onClick={() => {
        if (!window.confirm("Ausgabe löschen? Bestehende Abos behalten ihre Startausgabe.")) return;
        const data = new FormData();
        data.set("month", month);
        run(data);
      }}
    >
      Löschen
    </s-button>
  );
}

/** Welpenschutz und Feiertage */
export function StartSettingsForm({ settings }: { settings: StartSettings }) {
  const { onSubmit, pending, errors } = useActionForm(saveStartSettings, () => undefined);
  return (
    <form onSubmit={onSubmit}>
      <s-stack gap="base">
        <s-grid gridTemplateColumns="1fr 2fr" gap="base">
          <s-text-field
            label="Welpenschutz (Werktage)"
            name="puppyProtectionDays"
            value={String(settings.puppyProtectionDays)}
            error={errors.puppyProtectionDays}
            details="Mindestabstand zwischen Erstbestellung und nächster Abbuchung. 0 = aus."
          />
          <s-select
            label="Fällt der Termin in diese Frist"
            name="puppyProtectionMode"
            value={settings.puppyProtectionMode}
            error={errors.puppyProtectionMode}
          >
            <s-option value="shift">a) Abbuchung auf den ersten erlaubten Tag verschieben</s-option>
            <s-option value="next">
              b) Abbuchung auf den nächsten festen Termin (Box entfällt)
            </s-option>
          </s-select>
        </s-grid>
        <s-select
          label="Feiertage"
          name="holidayRegion"
          value={settings.holidayRegion}
          error={errors.holidayRegion}
          details="Werktage sind Montag bis Freitag ohne gesetzliche Feiertage."
        >
          {Object.entries(HOLIDAY_REGIONS).map(([value, label]) => (
            <s-option key={value} value={value}>
              {label}
            </s-option>
          ))}
        </s-select>
        <s-stack direction="inline" justifyContent="end">
          <s-button type="submit" variant="primary" loading={pending || undefined}>
            Speichern
          </s-button>
        </s-stack>
      </s-stack>
    </form>
  );
}
