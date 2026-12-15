/*
 * Polaris-Webkomponenten (<s-page>, <s-section>, …) und App-Bridge-Elemente (<ui-nav-menu>) sind
 * Custom Elements aus dem CDN (layout.tsx). Für JSX genügt eine lockere Typisierung.
 */
import type { DetailedHTMLProps, HTMLAttributes } from "react";

type CustomElement = DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
  [attr: string]: unknown;
};

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      [tag: `s-${string}`]: CustomElement;
      [tag: `ui-${string}`]: CustomElement;
    }
  }
}

/** Ergebnis des Resource Pickers (nur die Felder, die die App nutzt) */
export interface PickedResource {
  id: string;
  title?: string;
  displayName?: string;
  totalVariants?: number;
  variants?: { id: string; title?: string; displayName?: string }[];
  product?: { title?: string };
}

declare global {
  interface Window {
    shopify?: {
      idToken(): Promise<string>;
      toast: { show(message: string, options?: { isError?: boolean }): void };
      /** Auswahl im Admin; null bei Abbruch */
      resourcePicker(options: {
        type: "product" | "variant" | "collection";
        multiple?: boolean;
        action?: "select" | "add";
        selectionIds?: { id: string; variants?: { id: string }[] }[];
      }): Promise<PickedResource[] | null | undefined>;
    };
  }
}
