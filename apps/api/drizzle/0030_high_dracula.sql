CREATE TABLE "realized_gain_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"year" integer NOT NULL,
	"broker" text NOT NULL,
	"filename" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "realized_gain_lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"import_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"account_id" uuid,
	"account_mask" text,
	"account_label" text,
	"symbol" text NOT NULL,
	"security_name" text,
	"quantity" numeric(24, 8) NOT NULL,
	"date_acquired" date,
	"date_sold" date NOT NULL,
	"proceeds" numeric(18, 2) NOT NULL,
	"cost_basis" numeric(18, 2) NOT NULL,
	"short_term_gain" numeric(18, 2) NOT NULL,
	"long_term_gain" numeric(18, 2) NOT NULL,
	"wash_sale_disallowed" numeric(18, 2) DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "realized_gain_lots" ADD CONSTRAINT "realized_gain_lots_import_id_realized_gain_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."realized_gain_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "realized_gain_lots" ADD CONSTRAINT "realized_gain_lots_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "realized_gain_imports_year_idx" ON "realized_gain_imports" USING btree ("year");--> statement-breakpoint
CREATE INDEX "realized_gain_lots_year_idx" ON "realized_gain_lots" USING btree ("year");--> statement-breakpoint
CREATE INDEX "realized_gain_lots_year_account_idx" ON "realized_gain_lots" USING btree ("year","account_id");--> statement-breakpoint
CREATE INDEX "realized_gain_lots_import_idx" ON "realized_gain_lots" USING btree ("import_id");