"use client";

import { formatPrice, type DryRunReport } from "@bnz-abo/core";
import { useState } from "react";
import { useActionForm } from "../use-action-form";
import { dryRunAction, runNowAction } from "./actions";

/** Abgleich von Hand starten */
export function RunNow() {
  const { run, pending } = useActionForm(runNowAction, () => undefined);
  return (
    <s-button onClick={() => run(new FormData())} loading={pending || undefined}>
      Jetzt abgleichen
    </s-button>
  );
}

const list = (items: { legacyId: string; amount: number }[]) =>
  items.map((i) => `${i.legacyId} (${formatPrice(i.amount)})`).join(", ");

/** Trockenlauf: Liste der Altplattform für einen 21. hochladen und vergleichen */
export function DryRunForm({ defaultDay }: { defaultDay: string }) {
  const [report, setReport] = useState<DryRunReport | null>(null);
  const { onSubmit, pending, errors } = useActionForm(dryRunAction, (r) => {
    if (r.ok && r.data) setReport(r.data as DryRunReport);
  });
  return (
    <s-stack gap="base">
      <form onSubmit={onSubmit}>
        <s-stack gap="base">
          <s-date-field label="Abbuchungstag" name="day" value={defaultDay} error={errors.day} />
          <s-paragraph>
            Liste der Altplattform für diesen Tag als CSV mit den Spalten subscription_id und amount
            (Euro wie 19,90 oder Cent).
          </s-paragraph>
          <input type="file" name="file" accept=".csv,text/csv" required />
          <s-stack direction="inline" justifyContent="end">
            <s-button type="submit" loading={pending || undefined}>
              Vergleichen
            </s-button>
          </s-stack>
        </s-stack>
      </form>
      {report ? (
        <s-box padding="base" border="base" borderRadius="base">
          <s-stack gap="small-200">
            <s-text>
              {`App: ${report.app.count} Abbuchungen, ${formatPrice(report.app.amount)} · Altplattform: ${report.legacy.count}, ${formatPrice(report.legacy.amount)} · gleich: ${report.matched}`}
            </s-text>
            {report.amountDiffs.length > 0 ? (
              <s-text>
                {`Betrag weicht ab (${report.amountDiffs.length}): ${report.amountDiffs
                  .map(
                    (d) => `${d.legacyId} App ${formatPrice(d.app)} / alt ${formatPrice(d.legacy)}`,
                  )
                  .join(", ")}`}
              </s-text>
            ) : null}
            {report.onlyApp.length > 0 ? (
              <s-text>{`Nur in der App (${report.onlyApp.length}): ${list(report.onlyApp)}`}</s-text>
            ) : null}
            {report.onlyLegacy.length > 0 ? (
              <s-text>
                {`Nur in der Altplattform (${report.onlyLegacy.length}): ${list(report.onlyLegacy)}`}
              </s-text>
            ) : null}
          </s-stack>
        </s-box>
      ) : null}
    </s-stack>
  );
}
