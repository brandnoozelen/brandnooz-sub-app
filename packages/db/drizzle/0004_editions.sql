CREATE TABLE "editions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"month" text NOT NULL,
	"title" text NOT NULL,
	"sale_from" date NOT NULL,
	"sale_until" date NOT NULL,
	"delivery_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "editions_values" CHECK ("editions"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and "editions"."sale_from" <= "editions"."sale_until")
);
--> statement-breakpoint
ALTER TABLE "contracts" ADD COLUMN "start_edition" text;--> statement-breakpoint
ALTER TABLE "editions" ADD CONSTRAINT "editions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "editions_shop_id_month_index" ON "editions" USING btree ("shop_id","month");