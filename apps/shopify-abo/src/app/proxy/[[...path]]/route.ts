import { handlePortal, type PortalDeps } from "@/lib/portal/portal";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { offlineAdmin } from "@/lib/shopify/auth";

/*
 * Kundenportal über den App-Proxy: https://<shop>/apps/abo/… → https://APP_DOMAIN/proxy/…
 * (shopify.app.toml, [app_proxy]). Die Prüfung der Signatur übernimmt handlePortal.
 */
export const dynamic = "force-dynamic";

const deps = (): PortalDeps => ({
  db: db(),
  secret: env().SHOPIFY_API_SECRET,
  admin: offlineAdmin,
});

type Context = { params: Promise<{ path?: string[] }> };

export async function GET(request: Request, { params }: Context) {
  const { path = [] } = await params;
  return handlePortal(request, path, deps());
}

export const POST = GET;
