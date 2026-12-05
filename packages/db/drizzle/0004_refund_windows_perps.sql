CREATE TABLE "perp_trades" (
	"id" text PRIMARY KEY NOT NULL,
	"user_pubkey" text NOT NULL,
	"symbol" text NOT NULL,
	"side" "side" NOT NULL,
	"nonce" bigint NOT NULL,
	"position" text NOT NULL,
	"margin" bigint NOT NULL,
	"leverage_bps" integer NOT NULL,
	"notional" bigint NOT NULL,
	"entry_price_e8" bigint,
	"state" text NOT NULL,
	"open_tx" text,
	"close_tx" text,
	"payout" bigint,
	"pnl" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "hours" ADD COLUMN "kind" text DEFAULT 'HOURLY' NOT NULL;--> statement-breakpoint
CREATE INDEX "perp_trades_user" ON "perp_trades" USING btree ("user_pubkey","created_at");--> statement-breakpoint
CREATE INDEX "perp_trades_state" ON "perp_trades" USING btree ("state");--> statement-breakpoint
CREATE UNIQUE INDEX "perp_trades_position" ON "perp_trades" USING btree ("position");