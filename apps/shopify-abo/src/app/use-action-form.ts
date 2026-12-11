"use client";

import { useState, useTransition, type FormEvent } from "react";
import type { ActionResult } from "@/lib/action-auth";
import { submitWithToken } from "./submit";

/**
 * Formular an eine Server-Aktion schicken (mit frischem Session-Token, Toast mit dem Ergebnis).
 * Nach Erfolg lädt die Seite standardmäßig neu, damit die Server-Komponenten frische Daten zeigen.
 */
export function useActionForm(
  action: (formData: FormData) => Promise<ActionResult>,
  onSuccess: (result: ActionResult) => void = () => window.location.reload(),
) {
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});

  function run(formData: FormData) {
    start(async () => {
      const result = await submitWithToken(action, formData);
      setErrors(result.ok ? {} : (result.fieldErrors ?? {}));
      if (result.ok) onSuccess(result);
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run(new FormData(event.currentTarget));
  }

  return { onSubmit, run, pending, errors };
}
