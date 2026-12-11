-- Trennung je Shop für die Ausgaben (CLAUDE.md Regel 1). rls.db.test.ts prüft, dass keine fehlt.
ALTER TABLE "editions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "editions"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
