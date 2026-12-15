"use client";

import { useRef, useState, useTransition, type ReactNode } from "react";
import type { ActionResult } from "@/lib/action-auth";
import { submitWithToken } from "../submit";
import { useActionForm } from "../use-action-form";
import {
  contractAction,
  decideCancellationAction,
  exportCsvAction,
  previewBulkAction,
  refundAction,
  runBulkAction,
} from "./actions";

/* Formulare der Abo-Seiten (A7). Jede Aktion fragt das Session-Token frisch an (submit.ts). */

export interface ContractActionsView {
  id: string;
  status: string;
  shopifyBills: boolean;
  /** Nächste Abbuchung als JJJJ-MM-TT (Vorbelegung) */
  nextDay: string;
  tomorrow: string;
  charging: boolean;
  retryPending: boolean;
}

function OpButton({
  op,
  id,
  label,
  tone,
  extra,
}: {
  op: string;
  id: string;
  label: string;
  tone?: "critical";
  extra?: ReactNode;
}) {
  const { onSubmit, pending } = useActionForm(contractAction);
  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="op" value={op} />
      <input type="hidden" name="id" value={id} />
      <s-stack direction="inline" gap="small-200" alignItems="end">
        {extra}
        <s-button type="submit" tone={tone} loading={pending || undefined}>
          {label}
        </s-button>
      </s-stack>
    </form>
  );
}

/** Aktionen je nach Status: pausieren, fortsetzen, verschieben, kündigen, Zahlung */
export function ContractActions({ view }: { view: ContractActionsView }) {
  const running = view.status === "active" || view.status === "cancelled";
  const stopped = view.status === "paused" || view.status === "failed";
  const cancel = useActionForm(contractAction);
  if (view.status === "ended")
    return <s-paragraph>Dieses Abo ist beendet – keine Aktionen mehr.</s-paragraph>;
  return (
    <s-stack gap="base">
      {view.charging && (
        <s-banner tone="info">
          Die nächste Lieferung wird gerade abgebucht. Termin, Pause und sofortiges Beenden gehen
          wieder, sobald das Ergebnis da ist.
        </s-banner>
      )}
      {running && (
        <OpButton
          op="reschedule"
          id={view.id}
          label="Termin verschieben"
          extra={
            <s-date-field
              label="Nächste Abbuchung"
              name="day"
              value={view.nextDay}
              allow={`${view.tomorrow}--`}
            />
          }
        />
      )}
      {view.status === "active" && (
        <OpButton op="pause" id={view.id} label="Bis auf Weiteres pausieren" />
      )}
      {stopped && (
        <OpButton
          op="resume"
          id={view.id}
          label="Fortsetzen"
          extra={
            <s-date-field
              label="Nächste Abbuchung am"
              name="day"
              value={view.tomorrow}
              allow={`${view.tomorrow}--`}
            />
          }
        />
      )}
      {view.retryPending && (
        <OpButton op="retry" id={view.id} label="Abbuchung jetzt erneut versuchen" />
      )}
      {view.shopifyBills && (
        <OpButton op="paymentUpdate" id={view.id} label="Mail „Zahlungsart ändern“ senden" />
      )}
      <form onSubmit={cancel.onSubmit}>
        <input type="hidden" name="op" value="cancel" />
        <input type="hidden" name="id" value={view.id} />
        <s-stack gap="small-200">
          <s-select
            label="Kündigen"
            name="mode"
            value={view.status === "cancelled" ? "now" : "regular"}
          >
            {view.status !== "cancelled" && (
              <s-option value="regular">
                Zum nächstmöglichen Termin (Mindestlaufzeit, bezahlte Lieferungen)
              </s-option>
            )}
            <s-option value="now">Sofort beenden – keine weitere Lieferung</s-option>
          </s-select>
          <s-text-field
            label="Grund (steht im Verlauf und in der Auswertung)"
            name="reason"
            error={cancel.errors.reason}
          />
          <s-stack direction="inline" justifyContent="end">
            <s-button type="submit" tone="critical" loading={cancel.pending || undefined}>
              Kündigen
            </s-button>
          </s-stack>
        </s-stack>
      </form>
    </s-stack>
  );
}

/** Kündigung aus dem Kündigungsbutton entscheiden */
export function DecideCancellationForm({
  cancellationId,
  needsNumber,
}: {
  cancellationId: string;
  needsNumber: boolean;
}) {
  const { onSubmit, pending } = useActionForm(decideCancellationAction);
  const [decision, setDecision] = useState("accepted");
  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="cancellationId" value={cancellationId} />
      <s-stack gap="small-200">
        <s-select
          label="Entscheidung"
          name="decision"
          value={decision}
          onChange={(e) => setDecision((e.currentTarget as unknown as { value: string }).value)}
        >
          <s-option value="accepted">Übernehmen</s-option>
          <s-option value="rejected">Ablehnen</s-option>
        </s-select>
        {needsNumber && decision === "accepted" && (
          <s-text-field
            label="Abo-Nummer"
            name="number"
            details="Die Kündigung passt zu keinem Abo. Bitte das Abo des Kunden angeben."
          />
        )}
        <s-text-area
          label={decision === "rejected" ? "Begründung (steht in der Mail)" : "Notiz (optional)"}
          name="note"
        />
        <s-stack direction="inline" justifyContent="end">
          <s-button type="submit" variant="primary" loading={pending || undefined}>
            Entscheiden
          </s-button>
        </s-stack>
      </s-stack>
    </form>
  );
}

/** Erstattung einer bezahlten Lieferung (Weg B) */
export function RefundForm({ id, cycle, max }: { id: string; cycle: number; max: string }) {
  const { onSubmit, pending, errors } = useActionForm(refundAction);
  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="cycle" value={String(cycle)} />
      <s-stack direction="inline" gap="small-200" alignItems="end">
        <s-text-field
          label={`Betrag (höchstens ${max})`}
          name="amount"
          value={max.replace(/[^\d,]/g, "")}
          error={errors.amount}
        />
        <s-text-field label="Grund" name="reason" />
        <s-button type="submit" loading={pending || undefined}>
          Erstatten
        </s-button>
      </s-stack>
    </form>
  );
}

interface PreviewRow {
  id: string;
  number: number;
  email: string;
  ok: boolean;
  note: string;
}

/**
 * Massenaktion über die Liste: Die Checkboxen „ids“ stehen in den Zeilen (children). Erst die
 * Vorschau, dann ausführen – geändert werden nur Abos, die in der Vorschau „ok“ sind.
 */
export function BulkForm({ children }: { children: ReactNode }) {
  const form = useRef<HTMLFormElement>(null);
  const [action, setAction] = useState("shift");
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [pending, start] = useTransition();

  function data(okOnly: boolean): FormData {
    const fd = new FormData(form.current!);
    if (okOnly && preview) {
      fd.delete("ids");
      for (const r of preview) if (r.ok) fd.append("ids", r.id);
    }
    return fd;
  }

  function onPreview() {
    start(async () => {
      const result: ActionResult = await submitWithToken(previewBulkAction, data(false));
      setPreview(result.ok ? (result.data as PreviewRow[]) : null);
    });
  }

  function onRun() {
    start(async () => {
      const result = await submitWithToken(runBulkAction, data(true));
      if (result.ok) setPreview(null);
    });
  }

  return (
    <form ref={form} onSubmit={(e) => e.preventDefault()}>
      <s-stack gap="base">
        {children}
        <s-section heading="Massenaktion für die ausgewählten Abos">
          <s-stack gap="small-200">
            <s-grid gridTemplateColumns="1fr 1fr" gap="base">
              <s-select
                label="Aktion"
                name="action"
                value={action}
                onChange={(e) => {
                  setAction((e.currentTarget as unknown as { value: string }).value);
                  setPreview(null);
                }}
              >
                <s-option value="shift">Nächste Abbuchung verschieben</s-option>
                <s-option value="pause">Bis auf Weiteres pausieren</s-option>
                <s-option value="resume">Fortsetzen</s-option>
                <s-option value="cancel">Zum nächstmöglichen Termin kündigen</s-option>
              </s-select>
              {action === "shift" && (
                <s-text-field label="Um so viele Tage (negativ = früher)" name="days" value="7" />
              )}
              {action === "resume" && <s-date-field label="Nächste Abbuchung am" name="day" />}
              {action === "cancel" && <s-text-field label="Grund" name="reason" />}
            </s-grid>
            <s-stack direction="inline" gap="small-200" justifyContent="end">
              <s-button onClick={onPreview} loading={pending || undefined}>
                Vorschau
              </s-button>
              {preview && preview.some((r) => r.ok) && (
                <s-button variant="primary" onClick={onRun} loading={pending || undefined}>
                  {`Für ${preview.filter((r) => r.ok).length} Abos ausführen`}
                </s-button>
              )}
            </s-stack>
            {preview && (
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">Abo</s-table-header>
                  <s-table-header>Ergebnis</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {preview.map((r) => (
                    <s-table-row key={r.id}>
                      <s-table-cell>
                        {r.number} · {r.email}
                      </s-table-cell>
                      <s-table-cell>
                        <s-badge tone={r.ok ? "success" : "neutral"}>
                          {r.ok ? "wird geändert" : "übersprungen"}
                        </s-badge>{" "}
                        {r.note}
                      </s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
            )}
          </s-stack>
        </s-section>
      </s-stack>
    </form>
  );
}

/** CSV-Export der Liste (gleiche Filter) als Datei */
export function ExportButton({ query }: { query: string }) {
  const [pending, start] = useTransition();
  function onClick() {
    start(async () => {
      const fd = new FormData();
      fd.set("query", query);
      const result = await submitWithToken(exportCsvAction, fd);
      if (!result.ok || typeof result.data !== "string") return;
      const url = URL.createObjectURL(new Blob([result.data], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `abos-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    });
  }
  return (
    <s-button onClick={onClick} loading={pending || undefined}>
      CSV exportieren
    </s-button>
  );
}
