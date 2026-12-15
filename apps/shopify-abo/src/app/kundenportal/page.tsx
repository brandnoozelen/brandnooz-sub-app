import { getShopSettings, withShop } from "@bnz-abo/db";
import { adminFromSearchParams, type AdminSearchParams } from "@/lib/admin-page";
import { db } from "@/lib/db";
import { SessionBounce } from "../session-bounce";
import { PortalSettingsForm } from "./forms";

/**
 * Kundenportal im Shop (App-Proxy /apps/abo): Kunden pausieren, ändern die Adresse, kündigen.
 * Kündigen ist immer möglich (§ 312k BGB), auch ohne Anmeldung über den Kündigungsbutton.
 */
export default async function PortalSettingsPage({
  searchParams,
}: {
  searchParams: AdminSearchParams;
}) {
  const ctx = await adminFromSearchParams(searchParams);
  if (!ctx) return <SessionBounce />;
  const settings = await withShop(db(), ctx.shopId, (tx) => getShopSettings(tx, ctx.shopId));
  const base = `https://${ctx.shop}/apps/abo`;

  return (
    <s-page heading="Kundenportal">
      <s-section>
        <s-paragraph>
          Kunden melden sich mit ihrem Kundenkonto oder per E-Mail-Link an und verwalten ihre Abos
          unter {base}. Den Kündigungsbutton (ohne Anmeldung) gibt es unter {base}
          /kuendigungsbutton – er muss im Shop gut sichtbar verlinkt sein, z. B. im Footer
          („Verträge hier kündigen“).
        </s-paragraph>
      </s-section>
      <s-section heading="Einstellungen">
        <PortalSettingsForm
          view={{
            pauseLimitPerYear: settings.pauseLimitPerYear,
            pauseNote: settings.pauseNote,
            alertEmail: settings.alertEmail ?? "",
            actions: settings.customerActions,
          }}
        />
      </s-section>
    </s-page>
  );
}
