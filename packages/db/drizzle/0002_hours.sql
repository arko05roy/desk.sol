CREATE TABLE "hours" (
	"id" text PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"asset_class" text NOT NULL,
	"hour_start" timestamp with time zone NOT NULL,
	"end_ts" timestamp with time zone NOT NULL,
	"session" text NOT NULL,
	"session_flags" integer DEFAULT 0 NOT NULL,
	"bound_bps" integer NOT NULL,
	"busy_label" text,
	"rule_text" text NOT NULL,
	"state" text NOT NULL,
	"skip_reason" text,
	"market_id" bigint,
	"updown_market" text,
	"hour_book" text,
	"create_tx" text,
	"seeded_usdc" bigint,
	"open_price_e8" bigint,
	"open_publish_ts" bigint,
	"down_level_e8" bigint,
	"up_level_e8" bigint,
	"touch_down_market" text,
	"touch_up_market" text,
	"resolution_updown" "resolution_side",
	"resolution_touch_down" "resolution_side",
	"resolution_touch_up" "resolution_side",
	"evidence" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vault_ledger" (
	"id" serial PRIMARY KEY NOT NULL,
	"hour_id" text,
	"market" text NOT NULL,
	"kind" text NOT NULL,
	"usdc_delta" bigint NOT NULL,
	"tokens" jsonb,
	"tx" text NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vault_ledger" ADD CONSTRAINT "vault_ledger_hour_id_hours_id_fk" FOREIGN KEY ("hour_id") REFERENCES "public"."hours"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hours_symbol_start" ON "hours" USING btree ("symbol","hour_start");--> statement-breakpoint
CREATE INDEX "hours_state" ON "hours" USING btree ("state");--> statement-breakpoint
CREATE INDEX "hours_end" ON "hours" USING btree ("end_ts");--> statement-breakpoint
CREATE INDEX "vault_ledger_hour" ON "vault_ledger" USING btree ("hour_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vault_ledger_tx_market_kind" ON "vault_ledger" USING btree ("tx","market","kind");