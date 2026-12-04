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

declare global {
  interface Window {
    shopify?: { idToken(): Promise<string> };
  }
}
