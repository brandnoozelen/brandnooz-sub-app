-- Trennung je Shop für Mail-Vorlagen und Erstattungen (CLAUDE.md Regel 1). rls.db.test.ts prüft, dass keine fehlt.
ALTER TABLE "mail_templates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "mail_templates"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
--> statement-breakpoint
ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "refunds"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
