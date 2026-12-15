-- Trennung je Shop für den täglichen Abgleich (CLAUDE.md Regel 1). rls.db.test.ts prüft, dass keine fehlt.
ALTER TABLE "reconcile_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "reconcile_runs"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
