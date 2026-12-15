CREATE TABLE "portal_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portal_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shop_settings" DROP CONSTRAINT "shop_settings_values";--> statement-breakpoint
ALTER TABLE "mails" ALTER COLUMN "contract_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_settings" ADD COLUMN "pause_limit_per_year" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_settings" ADD COLUMN "pause_note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_tokens" ADD CONSTRAINT "portal_tokens_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_sessions_token_hash_index" ON "portal_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "portal_sessions_shop_id_expires_at_index" ON "portal_sessions" USING btree ("shop_id","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_tokens_token_hash_index" ON "portal_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "portal_tokens_shop_id_email_created_at_index" ON "portal_tokens" USING btree ("shop_id","email","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mails_shop_key_without_contract" ON "mails" USING btree ("shop_id","key") WHERE "mails"."contract_id" is null;--> statement-breakpoint
ALTER TABLE "shop_settings" ADD CONSTRAINT "shop_settings_values" CHECK ("shop_settings"."reminder_days" between 0 and 14 and "shop_settings"."after_failure" in ('pause', 'cancel')
        and jsonb_array_length("shop_settings"."retry_days") <= 5
        and "shop_settings"."puppy_protection_days" between 0 and 30
        and "shop_settings"."puppy_protection_mode" in ('shift', 'next')
        and "shop_settings"."sepa_lead_days" between 2 and 14
        and "shop_settings"."pause_limit_per_year" between 0 and 12);