"use client";

import { formatPrice, type MigrationReport } from "@bnz-abo/core";
import { useRef, useState } from "react";
import type { ActionResult } from "@/lib/action-auth";
import { useActionForm } from "../use-action-form";
import { batchAction, migrationFileAction, saveMappingAction } from "./actions";

const GROUP: Record<string, string> = {
  shopify: "PayPal über Shopify",
  paypal_direct: "PayPal direkt",
  adyen: "Adyen",
  gocardless: "GoCardless",
  active: "laufend",
  cancelled: "gekündigt, läuft noch",
};

const groupLabel = (key: string) =>
  key
    .split(":")
    .map((k) => GROUP[k] ?? k)
    .join(" – ");

/** Zuordnung hochladen (Box → Variante oder Angebot → Plan) */
export function MappingForm({ kind, label }: { kind: "editions" | "offers"; label: string }) {
  const { onSubmit, pending } = useActionForm(saveMappingAction);
  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="kind" value={kind} />
      <s-stack direction="inline" gap="base" alignItems="center">
        <s-text>{label}</s-text>
        <input type="file" name="file" accept=".csv,text/csv" required />
        <s-button type="submit" loading={pending || undefined}>
          Hochladen
        </s-button>
      </s-stack>
    </form>
  );
}

function ProblemList({ title, list }: { title: string; list: MigrationReport["problems"] }) {
  if (list.length === 0) return null;
  return (
    <s-stack gap="small-100">
      <s-heading>{title}</s-heading>
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">Zeile</s-table-header>
          <s-table-header>Abo-ID alt</s-table-header>
          <s-table-header>Meldung</s-table-header>
        </s-table-header-row>
        <s-table-body>
          {list.map((p) => (
            <s-table-row key={`${p.row}-${p.message}`}>
              <s-table-cell>{p.row}</s-table-cell>
              <s-table-cell>{p.legacyId}</s-table-cell>
              <s-table-cell>{p.message}</s-table-cell>
            </s-table-row>
          ))}
        </s-table-body>
      </s-table>
    </s-stack>
  );
}

export function ReportView({ report }: { report: MigrationReport }) {
  return (
    <s-stack gap="base">
      <s-stack direction="inline" gap="large">
        <s-text>{`Zeilen: ${report.rows}`}</s-text>
        <s-text>{`Bereit: ${report.ok}`}</s-text>
        <s-text>{`Fehler: ${report.errors}`}</s-text>
        <s-text>{`Übersprungen: ${report.skipped}`}</s-text>
        <s-text>{`Nächste Abbuchungen: ${formatPrice(report.amount)}`}</s-text>
      </s-stack>
      <s-stack direction="inline" gap="base">
        {Object.entries(report.byGroup).map(([k, n]) => (
          <s-badge key={k}>{`${groupLabel(k)}: ${n}`}</s-badge>
        ))}
      </s-stack>
      <ProblemList
        title="Fehler (müssen im Export oder in der Zuordnung korrigiert werden)"
        list={report.problems}
      />
      <ProblemList title="Übersprungen (ziehen bewusst nicht um)" list={report.skips} />
      <ProblemList title="Hinweise" list={report.warnings} />
    </s-stack>
  );
}

/** Exportdatei: erst Probelauf, dann Import */
export function MigrationFileForm() {
  const form = useRef<HTMLFormElement>(null);
  const [report, setReport] = useState<MigrationReport | null>(null);
  const onResult = (result: ActionResult) => {
    if (result.ok && result.data) setReport(result.data as MigrationReport);
  };
  const check = useActionForm(migrationFileAction, onResult);
  const importing = useActionForm(migrationFileAction, (r) => {
    onResult(r);
    window.location.reload();
  });
  const send = (mode: "check" | "import") => {
    if (!form.current?.reportValidity()) return;
    const data = new FormData(form.current);
    data.set("mode", mode);
    (mode === "check" ? check : importing).run(data);
  };
  const errors = { ...check.errors, ...importing.errors };
  return (
    <s-stack gap="base">
      <form ref={form} onSubmit={(e) => e.preventDefault()}>
        <s-stack gap="base">
          <s-text-field
            label="Kohorte"
            name="cohort"
            placeholder="z. B. 1 – Intern"
            error={errors.cohort}
            details="Abos einer Kohorte werden gemeinsam aktiviert."
          />
          <s-select label="PayPal" name="paypalRoute" value="shopify" error={errors.paypalRoute}>
            <s-option value="shopify">
              Über Shopify (Weg A, Vereinbarung wird in Shopify angelegt)
            </s-option>
            <s-option value="paypal_direct">Direkt durch die App (Weg B)</s-option>
          </s-select>
          <input type="file" name="file" accept=".csv,text/csv" required />
          <s-stack direction="inline" gap="small-200" justifyContent="end">
            <s-button onClick={() => send("check")} loading={check.pending || undefined}>
              Probelauf
            </s-button>
            <s-button
              variant="primary"
              onClick={() => send("import")}
              loading={importing.pending || undefined}
              disabled={!report || report.ok === 0 || undefined}
            >
              Importieren
            </s-button>
          </s-stack>
        </s-stack>
      </form>
      {report ? <ReportView report={report} /> : null}
    </s-stack>
  );
}

/** Aktionen je Lauf */
export function BatchActions({
  batchId,
  canActivate,
  canUndo,
  failedShopify,
  failedRefs,
}: {
  batchId: string;
  canActivate: boolean;
  canUndo: boolean;
  failedShopify: number;
  failedRefs: number;
}) {
  const { run, pending, errors } = useActionForm(batchAction);
  const [from, setFrom] = useState("");
  const [confirm, setConfirm] = useState(false);
  const send = (op: string, extra: Record<string, string> = {}) => {
    const data = new FormData();
    data.set("batchId", batchId);
    data.set("op", op);
    for (const [k, v] of Object.entries(extra)) data.set(k, v);
    run(data);
  };
  return (
    <s-stack gap="small-200">
      <s-stack direction="inline" gap="small-200">
        {failedShopify > 0 ? (
          <s-button onClick={() => send("retry")} loading={pending || undefined}>
            {`Shopify erneut (${failedShopify})`}
          </s-button>
        ) : null}
        <s-button onClick={() => send("refs")} loading={pending || undefined}>
          {failedRefs > 0 ? `Referenzen erneut prüfen (${failedRefs})` : "Referenzen prüfen"}
        </s-button>
        {canUndo ? (
          <s-button
            tone="critical"
            variant="tertiary"
            onClick={() => {
              if (window.confirm("Lauf zurücknehmen? Die Verträge werden in Shopify storniert."))
                send("undo", { confirm: "ja" });
            }}
          >
            Rückgängig
          </s-button>
        ) : null}
      </s-stack>
      {canActivate ? (
        <s-stack direction="inline" gap="small-200" alignItems="end">
          <s-date-field
            label="Stichtag"
            value={from}
            error={errors.from}
            onChange={(e) => setFrom((e.currentTarget as unknown as { value: string }).value)}
          />
          <s-checkbox
            label="Die Altplattform bucht diese Abos ab dem Stichtag nicht mehr ab und widerruft nichts."
            checked={confirm || undefined}
            error={errors.confirm}
            onChange={(e) =>
              setConfirm((e.currentTarget as unknown as { checked: boolean }).checked)
            }
          />
          <s-button
            variant="primary"
            onClick={() => send("activate", { from, confirm: confirm ? "ja" : "" })}
            loading={pending || undefined}
          >
            Aktivieren
          </s-button>
        </s-stack>
      ) : null}
    </s-stack>
  );
}
