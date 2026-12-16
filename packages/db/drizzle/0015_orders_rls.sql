-- Trennung je Shop für Cool-Pakete und -Gutscheine (CLAUDE.md Regel 1). rls.db.test.ts prüft, dass keine fehlt.
ALTER TABLE "cool_packages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "cool_packages"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
--> statement-breakpoint
ALTER TABLE "cool_vouchers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "cool_vouchers"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
