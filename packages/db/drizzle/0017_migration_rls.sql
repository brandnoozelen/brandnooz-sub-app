-- Trennung je Shop für den Umzug (CLAUDE.md Regel 1). rls.db.test.ts prüft, dass keine fehlt.
ALTER TABLE "migration_editions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "migration_editions"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
--> statement-breakpoint
ALTER TABLE "migration_offers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "migration_offers"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
--> statement-breakpoint
ALTER TABLE "migration_batches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "migration_batches"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
--> statement-breakpoint
ALTER TABLE "migration_contracts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "migration_contracts"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
