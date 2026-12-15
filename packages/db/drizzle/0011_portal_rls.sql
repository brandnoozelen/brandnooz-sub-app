-- Trennung je Shop für das Kundenportal (CLAUDE.md Regel 1). rls.db.test.ts prüft, dass keine fehlt.
ALTER TABLE "portal_tokens" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "portal_tokens"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
--> statement-breakpoint
ALTER TABLE "portal_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "portal_sessions"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
