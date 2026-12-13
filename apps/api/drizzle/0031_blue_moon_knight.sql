ALTER TYPE "public"."account_source" ADD VALUE 'direct';--> statement-breakpoint
CREATE TABLE "connect_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"webhook_token_enc" text NOT NULL,
	"extension_token_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"institution_id" uuid,
	"label" text NOT NULL,
	"config_enc" text,
	"cursor" text,
	"status" "plaid_item_status" DEFAULT 'active' NOT NULL,
	"last_error" text,
	"last_synced_at" timestamp with time zone,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "institutions" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "investment_transactions" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "securities" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "securities" ADD COLUMN "cusip" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "fitid" text;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_institution_id_institutions_id_fk" FOREIGN KEY ("institution_id") REFERENCES "public"."institutions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_connection_idx" ON "accounts" USING btree ("connection_id");--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_external_id_unique" UNIQUE("external_id");--> statement-breakpoint
ALTER TABLE "institutions" ADD CONSTRAINT "institutions_external_id_unique" UNIQUE("external_id");--> statement-breakpoint
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_external_id_unique" UNIQUE("external_id");--> statement-breakpoint
ALTER TABLE "securities" ADD CONSTRAINT "securities_external_id_unique" UNIQUE("external_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_external_id_unique" UNIQUE("external_id");