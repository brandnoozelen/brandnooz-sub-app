"use client";

import { useActionForm } from "../use-action-form";
import { retryMailAction, saveMailTemplateAction } from "./actions";

export interface MailTemplateView {
  key: string;
  subject: string;
  heading: string;
  intro: string;
  outro: string;
}

/** Betreff, Überschrift und eigene Absätze einer Abo-Mail; leer = Standard */
export function MailTemplateForm({ view }: { view: MailTemplateView }) {
  const { onSubmit, pending } = useActionForm(saveMailTemplateAction);
  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="key" value={view.key} />
      <s-stack gap="small-200">
        <s-text-field label="Betreff" name="subject" value={view.subject} placeholder="Standard" />
        <s-text-field
          label="Überschrift"
          name="heading"
          value={view.heading}
          placeholder="Standard"
        />
        <s-text-area label="Text am Anfang" name="intro" value={view.intro} />
        <s-text-area label="Text am Ende" name="outro" value={view.outro} />
        <s-stack direction="inline" justifyContent="end">
          <s-button type="submit" loading={pending || undefined}>
            Speichern
          </s-button>
        </s-stack>
      </s-stack>
    </form>
  );
}

/** Fehlgeschlagene Mail erneut versuchen */
export function RetryMailButton({ id }: { id: string }) {
  const { onSubmit, pending } = useActionForm(retryMailAction);
  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="id" value={id} />
      <s-button type="submit" variant="tertiary" loading={pending || undefined}>
        Erneut versuchen
      </s-button>
    </form>
  );
}
