import { PAYMENT_OK } from "@bnz-abo/core";
import { orderModuleSettings, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { db } from "@/lib/db";
import { SessionBounce } from "../session-bounce";
import { OrderTagsForm } from "./forms";

/**
 * Bestell-Tags für easyDHL (A8): Die App setzt sie bei jeder neuen und bezahlten Bestellung und
 * nach jeder eigenen Abbuchung. Tags werden nur ergänzt, nie entfernt.
 */
export default async function OrderTagsPage({ searchParams }: { searchParams: AdminSearchParams }) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const { tags } = await withShop(db(), ctx.shopId, (tx) => orderModuleSettings(tx, ctx.shopId));
  return (
    <s-page heading="Bestell-Tags">
      <s-section>
        <s-paragraph>
          easyDHL wählt Versandprodukt und Services nach den Tags der Bestellung. „{PAYMENT_OK}“
          kommt fest an jede bezahlte Bestellung (auch 0 €) – easyDHL druckt nur damit. „Gratisbox“
          setzt die App beim Gratis-Artikel der Erstbestellung. Stornierte Bestellungen bekommen
          keine Tags; einmal gesetzte Tags entfernt die App nie.
        </s-paragraph>
      </s-section>
      <s-section heading="Tags">
        <OrderTagsForm view={tags} />
      </s-section>
    </s-page>
  );
}
