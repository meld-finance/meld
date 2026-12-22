CREATE TABLE "equity_vest_dismissals" (
	"key" text PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'dismissed' NOT NULL,
	"reason" text,
	"vest_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "holding_vested_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"date" date NOT NULL,
	"account_id" uuid NOT NULL,
	"security_id" uuid NOT NULL,
	"quantity" numeric(24, 8) NOT NULL,
	"vested_quantity" numeric(24, 8) NOT NULL,
	"vested_value" numeric(18, 2),
	"institution_price" numeric(18, 6),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "equity_vest_dismissals" ADD CONSTRAINT "equity_vest_dismissals_vest_id_equity_vests_id_fk" FOREIGN KEY ("vest_id") REFERENCES "public"."equity_vests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holding_vested_snapshots" ADD CONSTRAINT "holding_vested_snapshots_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holding_vested_snapshots" ADD CONSTRAINT "holding_vested_snapshots_security_id_securities_id_fk" FOREIGN KEY ("security_id") REFERENCES "public"."securities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "holding_vested_snapshots_date_acct_sec_idx" ON "holding_vested_snapshots" USING btree ("date","account_id","security_id");--> statement-breakpoint
CREATE INDEX "holding_vested_snapshots_acct_sec_date_idx" ON "holding_vested_snapshots" USING btree ("account_id","security_id","date");