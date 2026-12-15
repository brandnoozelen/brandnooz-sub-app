-- Trennung je Shop für die Zugänge bei Zahlungsanbietern (CLAUDE.md Regel 1).
-- rls.db.test.ts prüft, dass keine fehlt.
ALTER TABLE "provider_accounts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "provider_accounts"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
