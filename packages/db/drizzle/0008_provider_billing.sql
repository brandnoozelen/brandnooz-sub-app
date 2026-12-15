CREATE TABLE "provider_accounts" (
	"shop_id" uuid NOT NULL,
	"provider" "billing_provider" NOT NULL,
	"credentials_encrypted" text NOT NULL,
	"sandbox" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_accounts_shop_id_provider_pk" PRIMARY KEY("shop_id","provider"),
	CONSTRAINT "provider_accounts_not_shopify" CHECK ("provider_accounts"."provider" <> 'shopify')
);
--> statement-breakpoint
ALTER TABLE "shop_settings" DROP CONSTRAINT "shop_settings_values";--> statement-breakpoint
ALTER TABLE "billing_cycles" ADD COLUMN "order_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "billing_cycles" ADD COLUMN "charged_back_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shop_settings" ADD COLUMN "sepa_lead_days" integer DEFAULT 6 NOT NULL;--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD CONSTRAINT "provider_accounts_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_settings" ADD CONSTRAINT "shop_settings_values" CHECK ("shop_settings"."reminder_days" between 0 and 14 and "shop_settings"."after_failure" in ('pause', 'cancel')
        and jsonb_array_length("shop_settings"."retry_days") <= 5
        and "shop_settings"."puppy_protection_days" between 0 and 30
        and "shop_settings"."puppy_protection_mode" in ('shift', 'next')
        and "shop_settings"."sepa_lead_days" between 2 and 14);