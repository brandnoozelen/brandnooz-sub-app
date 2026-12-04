import { sql } from "@bnz-abo/db";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Health-Check für Caddy/Uptime: App läuft und erreicht die Datenbank. */
export async function GET(): Promise<Response> {
  try {
    await db().execute(sql`select 1`);
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
