"use client";

import { useEffect } from "react";

/**
 * Ohne id_token in der URL (z. B. Neuladen im Admin): Session-Token bei App Bridge holen und die
 * Seite mit id_token neu laden, damit der Server den Shop kennt.
 */
export function SessionBounce() {
  useEffect(() => {
    void (async () => {
      const token = await window.shopify?.idToken();
      if (!token) return;
      const url = new URL(window.location.href);
      url.searchParams.set("id_token", token);
      window.location.replace(url.toString());
    })();
  }, []);
  return (
    <s-page heading="brandnooz Abo">
      <s-section>
        <s-paragraph>Wird geladen …</s-paragraph>
      </s-section>
    </s-page>
  );
}
