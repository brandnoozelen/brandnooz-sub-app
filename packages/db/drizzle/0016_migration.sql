CREATE TABLE "migration_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"cohort" text NOT NULL,
	"file_name" text DEFAULT '' NOT NULL,
	"paypal_route" text DEFAULT 'shopify' NOT NULL,
	"report" jsonb NOT NULL,
	"status" text DEFAULT 'imported' NOT NULL,
	"staff_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	CONSTRAINT "migration_batches_status" CHECK ("migration_batches"."status" in ('imported', 'undoing', 'undone')),
	CONSTRAINT "migration_batches_paypal" CHECK ("migration_batches"."paypal_route" in ('shopify', 'paypal_direct'))
);
--> statement-breakpoint
CREATE TABLE "migration_contracts" (
	"contract_id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"legacy_id" text NOT NULL,
	"shopify_state" text DEFAULT 'pending' NOT NULL,
	"shopify_error" text,
	"payment_method_gid" text,
	"payload_encrypted" text,
	"ref_check" text DEFAULT 'unchecked' NOT NULL,
	"ref_error" text,
	"billing_from" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "migration_contracts_states" CHECK ("migration_contracts"."shopify_state" in ('pending', 'created', 'failed')
        and "migration_contracts"."ref_check" in ('unchecked', 'ok', 'failed', 'not_needed'))
);
--> statement-breakpoint
CREATE TABLE "migration_editions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"legacy_key" text NOT NULL,
	"variant_gid" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"sku" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "migration_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"offer_id" text NOT NULL,
	"plan_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "migration_batches" ADD CONSTRAINT "migration_batches_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "migration_contracts" ADD CONSTRAINT "migration_contracts_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "migration_contracts" ADD CONSTRAINT "migration_contracts_batch_id_migration_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."migration_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "migration_contracts" ADD CONSTRAINT "migration_contracts_contract_same_shop" FOREIGN KEY ("contract_id","shop_id") REFERENCES "public"."contracts"("id","shop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "migration_editions" ADD CONSTRAINT "migration_editions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "migration_offers" ADD CONSTRAINT "migration_offers_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "migration_offers" ADD CONSTRAINT "migration_offers_plan_same_shop" FOREIGN KEY ("plan_id","shop_id") REFERENCES "public"."plans"("id","shop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "migration_batches_shop_id_cohort_index" ON "migration_batches" USING btree ("shop_id","cohort");--> statement-breakpoint
CREATE INDEX "migration_contracts_shop_id_batch_id_index" ON "migration_contracts" USING btree ("shop_id","batch_id");--> statement-breakpoint
CREATE INDEX "migration_contracts_shop_id_shopify_state_index" ON "migration_contracts" USING btree ("shop_id","shopify_state");--> statement-breakpoint
CREATE UNIQUE INDEX "migration_editions_shop_id_legacy_key_index" ON "migration_editions" USING btree ("shop_id","legacy_key");--> statement-breakpoint
CREATE UNIQUE INDEX "migration_offers_shop_id_offer_id_index" ON "migration_offers" USING btree ("shop_id","offer_id");