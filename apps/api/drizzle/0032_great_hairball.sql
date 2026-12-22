ALTER TABLE "liabilities" ADD COLUMN "loan_type" text;--> statement-breakpoint
ALTER TABLE "liabilities" ADD COLUMN "interest_rate_type" text;--> statement-breakpoint
ALTER TABLE "liabilities" ADD COLUMN "monthly_escrow" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "liabilities" ADD COLUMN "term_months" integer;--> statement-breakpoint
ALTER TABLE "liabilities" ADD COLUMN "linked_manual_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "liabilities" ADD COLUMN "balance_as_of" date;--> statement-breakpoint
ALTER TABLE "liabilities" ADD COLUMN "auto_amortize" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "liabilities" ADD COLUMN "last_amortized_date" date;--> statement-breakpoint
ALTER TABLE "liabilities" ADD COLUMN "balance_update_reminder_days" integer;--> statement-breakpoint
ALTER TABLE "liabilities" ADD COLUMN "notes" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "linked_loan_account_id" uuid;--> statement-breakpoint
ALTER TABLE "liabilities" ADD CONSTRAINT "liabilities_linked_manual_asset_id_manual_assets_id_fk" FOREIGN KEY ("linked_manual_asset_id") REFERENCES "public"."manual_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_linked_loan_account_id_accounts_id_fk" FOREIGN KEY ("linked_loan_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "liabilities_linked_asset_idx" ON "liabilities" USING btree ("linked_manual_asset_id");--> statement-breakpoint
CREATE INDEX "transactions_linked_loan_idx" ON "transactions" USING btree ("linked_loan_account_id");