"use client";

import { useTransition } from "react";
import { createBrandnoozPlans } from "./actions";
import { submitWithToken } from "../submit";

/** Legt die Brandnooz-Vorlage an und lädt die Liste neu. */
export function TemplateButton() {
  const [pending, start] = useTransition();
  return (
    <s-button
      loading={pending || undefined}
      onClick={() =>
        start(async () => {
          const result = await submitWithToken(createBrandnoozPlans, new FormData());
          if (result.ok) window.location.reload();
        })
      }
    >
      Brandnooz-Vorlage anlegen
    </s-button>
  );
}
