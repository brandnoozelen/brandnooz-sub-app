CREATE TYPE "public"."billing_provider" AS ENUM('shopify', 'adyen', 'gocardless', 'paypal_direct');--> statement-breakpoint
CREATE TYPE "public"."contract_status" AS ENUM('active', 'paused', 'cancelled', 'ended', 'failed');--> statement-breakpoint
CREATE TYPE "public"."cycle_status" AS ENUM('scheduled', 'charging', 'paid', 'failed', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."interval_unit" AS ENUM('day', 'week', 'month', 'year');--> statement-breakpoint
CREATE TABLE "billing_cycles" (
	"shop_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"cycle" integer NOT NULL,
	"status" "cycle_status" DEFAULT 'scheduled' NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"amount" integer NOT NULL,
	"shopify_order_gid" text,
	"shopify_billing_attempt_gid" text,
	"provider_payment_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"reminded_at" timestamp with time zone,
	"retry_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_cycles_contract_id_cycle_pk" PRIMARY KEY("contract_id","cycle"),
	CONSTRAINT "billing_cycles_values" CHECK ("billing_cycles"."cycle" >= 1 and "billing_cycles"."attempts" >= 0 and "billing_cycles"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cancellations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"contract_id" uuid,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"contract" text NOT NULL,
	"kind" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"effective_date" text,
	"applied" boolean DEFAULT false NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decision" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	CONSTRAINT "cancellations_kind" CHECK ("cancellations"."kind" in ('ordinary', 'extraordinary')),
	CONSTRAINT "cancellations_decision" CHECK ("cancellations"."decision" is null or "cancellations"."decision" in ('accepted', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "contract_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"type" text NOT NULL,
	"actor" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contract_events_actor" CHECK ("contract_events"."actor" in ('merchant', 'customer', 'system', 'import'))
);
--> statement-breakpoint
CREATE TABLE "contract_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"shopify_line_gid" text,
	"variant_gid" text NOT NULL,
	"sku" text DEFAULT '' NOT NULL,
	"title" text NOT NULL,
	"quantity" integer NOT NULL,
	"base_price" integer NOT NULL,
	"pending_price" integer,
	"pending_from" timestamp with time zone,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "contract_lines_values" CHECK ("contract_lines"."quantity" between 1 and 99 and "contract_lines"."base_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "contracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"shopify_contract_gid" text,
	"shopify_customer_gid" text,
	"email" text NOT NULL,
	"status" "contract_status" DEFAULT 'active' NOT NULL,
	"plan_id" uuid,
	"terms" jsonb NOT NULL,
	"billing_provider" "billing_provider" NOT NULL,
	"payment_ref_encrypted" text,
	"billing_from" date,
	"started_at" timestamp with time zone NOT NULL,
	"next_billing_at" timestamp with time zone,
	"deliveries" integer DEFAULT 0 NOT NULL,
	"paused_until" timestamp with time zone,
	"pause_year" integer,
	"pauses_in_year" integer DEFAULT 0 NOT NULL,
	"cancelled_at" timestamp with time zone,
	"ends_after_delivery" integer,
	"cancel_reason" text,
	"schedule_anchor" timestamp with time zone,
	"anchor_cycle" integer,
	"retention_discount" jsonb,
	"prepaid_through" integer,
	"gift_info" jsonb,
	"import_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contracts_id_shop" UNIQUE("id","shop_id"),
	CONSTRAINT "contracts_values" CHECK ("contracts"."number" >= 1 and "contracts"."deliveries" >= 0 and "contracts"."pauses_in_year" >= 0
        and ("contracts"."ends_after_delivery" is null or "contracts"."ends_after_delivery" >= 0)
        and ("contracts"."billing_provider" = 'shopify' or "contracts"."payment_ref_encrypted" is not null
             or "contracts"."billing_from" is null))
);
--> statement-breakpoint
CREATE TABLE "plan_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"product_gid" text,
	"variant_gid" text,
	"title" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_products_one_target" CHECK (num_nonnulls("plan_products"."product_gid", "plan_products"."variant_gid") = 1)
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"name" text NOT NULL,
	"interval_unit" interval_unit NOT NULL,
	"interval_count" integer NOT NULL,
	"discount" jsonb DEFAULT '{"type":"none"}'::jsonb NOT NULL,
	"discount_steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"min_deliveries" integer,
	"max_deliveries" integer,
	"gift" jsonb,
	"trial" jsonb,
	"fixed" jsonb,
	"prepaid" jsonb,
	"is_gift" boolean DEFAULT false NOT NULL,
	"pause_limit_per_year" integer,
	"active" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"shopify_group_gid" text,
	"shopify_plan_gid" text,
	"synced_at" timestamp with time zone,
	"sync_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plans_id_shop" UNIQUE("id","shop_id"),
	CONSTRAINT "plans_values" CHECK ("plans"."interval_count" between 1 and 365
        and ("plans"."min_deliveries" is null or "plans"."min_deliveries" >= 1)
        and ("plans"."max_deliveries" is null or "plans"."max_deliveries" >= 1)
        and ("plans"."pause_limit_per_year" is null or "plans"."pause_limit_per_year" >= 0))
);
--> statement-breakpoint
CREATE TABLE "shop_settings" (
	"shop_id" uuid PRIMARY KEY NOT NULL,
	"customer_actions" jsonb DEFAULT '["pause","changeAddress"]'::jsonb NOT NULL,
	"reminder_days" integer DEFAULT 7 NOT NULL,
	"retry_days" jsonb DEFAULT '[3,7]'::jsonb NOT NULL,
	"after_failure" text DEFAULT 'pause' NOT NULL,
	"puppy_protection_days" integer DEFAULT 7 NOT NULL,
	"puppy_protection_mode" text DEFAULT 'shift' NOT NULL,
	"holiday_region" text DEFAULT 'DE' NOT NULL,
	"cancel_reasons" jsonb DEFAULT '[{"id":"too_much","label":"Zu viel Ware – ich komme nicht hinterher","offer":{"type":"interval"}},{"id":"too_expensive","label":"Zu teuer","offer":{"type":"discount","percent":15,"deliveries":3}},{"id":"not_needed","label":"Brauche gerade nichts","offer":{"type":"pause","days":60}},{"id":"unhappy","label":"Bin nicht zufrieden","offer":null}]'::jsonb NOT NULL,
	"alert_email" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_settings_values" CHECK ("shop_settings"."reminder_days" between 0 and 14 and "shop_settings"."after_failure" in ('pause', 'cancel')
        and jsonb_array_length("shop_settings"."retry_days") <= 5
        and "shop_settings"."puppy_protection_days" between 0 and 30
        and "shop_settings"."puppy_protection_mode" in ('shift', 'next'))
);
--> statement-breakpoint
ALTER TABLE "billing_cycles" ADD CONSTRAINT "billing_cycles_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_cycles" ADD CONSTRAINT "billing_cycles_contract_same_shop" FOREIGN KEY ("contract_id","shop_id") REFERENCES "public"."contracts"("id","shop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cancellations" ADD CONSTRAINT "cancellations_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cancellations" ADD CONSTRAINT "cancellations_contract_same_shop" FOREIGN KEY ("contract_id","shop_id") REFERENCES "public"."contracts"("id","shop_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_events" ADD CONSTRAINT "contract_events_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_events" ADD CONSTRAINT "contract_events_contract_same_shop" FOREIGN KEY ("contract_id","shop_id") REFERENCES "public"."contracts"("id","shop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_lines" ADD CONSTRAINT "contract_lines_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_lines" ADD CONSTRAINT "contract_lines_contract_same_shop" FOREIGN KEY ("contract_id","shop_id") REFERENCES "public"."contracts"("id","shop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_plan_same_shop" FOREIGN KEY ("plan_id","shop_id") REFERENCES "public"."plans"("id","shop_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_products" ADD CONSTRAINT "plan_products_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_products" ADD CONSTRAINT "plan_products_plan_same_shop" FOREIGN KEY ("plan_id","shop_id") REFERENCES "public"."plans"("id","shop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_settings" ADD CONSTRAINT "shop_settings_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_cycles_status_due_at_index" ON "billing_cycles" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "billing_cycles_provider_payment_id_index" ON "billing_cycles" USING btree ("provider_payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_cycles_one_open" ON "billing_cycles" USING btree ("contract_id") WHERE "billing_cycles"."status" in ('scheduled', 'charging');--> statement-breakpoint
CREATE INDEX "cancellations_shop_id_received_at_index" ON "cancellations" USING btree ("shop_id","received_at");--> statement-breakpoint
CREATE INDEX "contract_events_contract_id_created_at_index" ON "contract_events" USING btree ("contract_id","created_at");--> statement-breakpoint
CREATE INDEX "contract_lines_contract_id_index" ON "contract_lines" USING btree ("contract_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_shop_id_number_index" ON "contracts" USING btree ("shop_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_shop_id_import_ref_index" ON "contracts" USING btree ("shop_id","import_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_shop_id_shopify_contract_gid_index" ON "contracts" USING btree ("shop_id","shopify_contract_gid");--> statement-breakpoint
CREATE INDEX "contracts_shop_id_status_index" ON "contracts" USING btree ("shop_id","status");--> statement-breakpoint
CREATE INDEX "contracts_next_billing_at_index" ON "contracts" USING btree ("next_billing_at");--> statement-breakpoint
CREATE INDEX "contracts_shop_id_email_index" ON "contracts" USING btree ("shop_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_products_plan_id_product_gid_index" ON "plan_products" USING btree ("plan_id","product_gid");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_products_plan_id_variant_gid_index" ON "plan_products" USING btree ("plan_id","variant_gid");--> statement-breakpoint
CREATE INDEX "plan_products_shop_id_index" ON "plan_products" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "plans_shop_id_index" ON "plans" USING btree ("shop_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plans_shop_id_shopify_plan_gid_index" ON "plans" USING btree ("shop_id","shopify_plan_gid");