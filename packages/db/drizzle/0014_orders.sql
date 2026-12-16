CREATE TABLE "cool_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"variant_gid" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"vouchers" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cool_packages_vouchers" CHECK ("cool_packages"."vouchers" between 1 and 12)
);
--> statement-breakpoint
CREATE TABLE "cool_vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"order_gid" text NOT NULL,
	"order_name" text DEFAULT '' NOT NULL,
	"position" integer NOT NULL,
	"customer_gid" text NOT NULL,
	"email" text NOT NULL,
	"code" text NOT NULL,
	"amount" integer,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"discount_gid" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_in_shopify_at" timestamp with time zone,
	CONSTRAINT "cool_vouchers_values" CHECK ("cool_vouchers"."position" >= 1 and "cool_vouchers"."status" in ('pending', 'created', 'failed')
        and ("cool_vouchers"."amount" is null or "cool_vouchers"."amount" > 0))
);
--> statement-breakpoint
ALTER TABLE "shop_settings" ADD COLUMN "order_tags" jsonb DEFAULT '{"newCustomer":"Neukunde","prime":"Prime","alcohol":"Alkohol","subscriber":"Abonnent","gift":"Geschenk","primeSource":{"customerTag":"prime","metafield":""},"alcoholSource":{"customerTag":"alkohol","metafield":""}}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_settings" ADD COLUMN "cool" jsonb DEFAULT '{"collectionGid":null,"voucherValue":null,"validityYears":3,"prefix":"COOL","combinesWithProduct":true,"combinesWithOrder":false,"combinesWithShipping":true}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "cool_packages" ADD CONSTRAINT "cool_packages_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cool_vouchers" ADD CONSTRAINT "cool_vouchers_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cool_packages_shop_id_variant_gid_index" ON "cool_packages" USING btree ("shop_id","variant_gid");--> statement-breakpoint
CREATE UNIQUE INDEX "cool_vouchers_shop_id_order_gid_position_index" ON "cool_vouchers" USING btree ("shop_id","order_gid","position");--> statement-breakpoint
CREATE UNIQUE INDEX "cool_vouchers_shop_id_code_index" ON "cool_vouchers" USING btree ("shop_id","code");--> statement-breakpoint
CREATE INDEX "cool_vouchers_shop_id_status_index" ON "cool_vouchers" USING btree ("shop_id","status");--> statement-breakpoint
CREATE INDEX "cool_vouchers_shop_id_email_index" ON "cool_vouchers" USING btree ("shop_id","email");