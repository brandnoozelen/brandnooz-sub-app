"use client";

import { useEffect, useState } from "react";

/**
 * Ohne gültiges id_token in der URL (Neuladen, Link innerhalb der App): Session-Token bei App Bridge
 * holen und die Seite damit neu laden. Außerhalb des Shopify-Admins gibt es kein Token – dann ein Hinweis.
 */
export function SessionBounce() {
  const [outside, setOutside] = useState(false);
  useEffect(() => {
    void (async () => {
      const token = await window.shopify?.idToken().catch(() => null);
      if (!token) {
        setOutside(true);
        return;
      }
      const url = new URL(window.location.href);
      url.searchParams.set("id_token", token);
      window.location.replace(url.toString());
    })();
  }, []);
  return (
    <s-page heading="brandnooz Abo">
      <s-section>
        <s-paragraph>
          {outside ? "Diese App wird im Shopify-Admin geöffnet." : "Wird geladen …"}
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
