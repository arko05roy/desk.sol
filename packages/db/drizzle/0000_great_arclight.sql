CREATE TYPE "public"."moment_kind" AS ENUM('EARNINGS');--> statement-breakpoint
CREATE TYPE "public"."moment_status" AS ENUM('UPCOMING', 'OPEN', 'LIVE', 'CLOSED', 'RESOLVED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."protection_direction" AS ENUM('GAP_UP', 'GAP_DOWN');--> statement-breakpoint
CREATE TYPE "public"."ref_kind" AS ENUM('OPEN', 'CLOSE');--> statement-breakpoint
CREATE TYPE "public"."report_timing" AS ENUM('BMO', 'AMC', 'UNKNOWN');--> statement-breakpoint
CREATE TYPE "public"."resolution_side" AS ENUM('YES', 'NO');--> statement-breakpoint
CREATE TYPE "public"."side" AS ENUM('UP', 'DOWN');--> statement-breakpoint
CREATE TYPE "public"."trade_state" AS ENUM('QUOTED', 'SIGNED', 'OPEN', 'LIVE', 'CLOSING', 'SETTLED', 'FAILED_REFUNDED');--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" text NOT NULL,
	"payload" jsonb,
	"tx" text,
	"actor" text NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_trades" (
	"id" text PRIMARY KEY NOT NULL,
	"user_pubkey" text NOT NULL,
	"moment_id" text NOT NULL,
	"side" "side" NOT NULL,
	"nonce" bigint NOT NULL,
	"max_loss" bigint NOT NULL,
	"margin" bigint NOT NULL,
	"premium" bigint NOT NULL,
	"notional" bigint NOT NULL,
	"leverage_bps" integer NOT NULL,
	"router_trade_pda" text,
	"perp_position_ref" text,
	"yes_tokens" bigint,
	"debit" bigint,
	"state" "trade_state" DEFAULT 'QUOTED' NOT NULL,
	"open_tx" text,
	"close_tx" text,
	"claim_tx" text,
	"realized_pnl" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "event_trades_router_trade_pda_unique" UNIQUE("router_trade_pda")
);
--> statement-breakpoint
CREATE TABLE "moments" (
	"id" text PRIMARY KEY NOT NULL,
	"ticker" text NOT NULL,
	"kind" "moment_kind" DEFAULT 'EARNINGS' NOT NULL,
	"event_date" date NOT NULL,
	"timing" "report_timing" NOT NULL,
	"event_ts" timestamp with time zone NOT NULL,
	"window_open_ts" timestamp with time zone NOT NULL,
	"window_close_ts" timestamp with time zone NOT NULL,
	"expected_move_bps" integer,
	"rule_text" text NOT NULL,
	"price_source" text NOT NULL,
	"status" "moment_status" DEFAULT 'UPCOMING' NOT NULL,
	"date_confirmed" boolean DEFAULT false NOT NULL,
	"confirmation" jsonb,
	"sources" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "protection_markets" (
	"id" serial PRIMARY KEY NOT NULL,
	"moment_id" text NOT NULL,
	"direction" "protection_direction" NOT NULL,
	"threshold_bps" integer NOT NULL,
	"pm_market" text NOT NULL,
	"lookup_table" text,
	"end_ts" timestamp with time zone NOT NULL,
	"seeded_usdc" bigint NOT NULL,
	"resolution" "resolution_side",
	"resolution_tx" text,
	"evidence" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "protection_markets_pm_market_unique" UNIQUE("pm_market")
);
--> statement-breakpoint
CREATE TABLE "reference_prices" (
	"moment_id" text NOT NULL,
	"kind" "ref_kind" NOT NULL,
	"price_e8" bigint NOT NULL,
	"source" text NOT NULL,
	"slot" bigint,
	"ts" timestamp with time zone NOT NULL,
	CONSTRAINT "reference_prices_moment_id_kind_pk" PRIMARY KEY("moment_id","kind")
);
--> statement-breakpoint
CREATE TABLE "symbols" (
	"symbol" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"classifications" text[] DEFAULT '{}' NOT NULL,
	"phoenix_market" text NOT NULL,
	"max_leverage_bps" integer NOT NULL,
	"mm_bps" integer NOT NULL,
	"taker_fee_bps" integer NOT NULL,
	"active" boolean NOT NULL,
	"cik" text,
	"expected_move_bps" integer,
	"expected_move_evidence" jsonb,
	"expected_move_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_trades" ADD CONSTRAINT "event_trades_moment_id_moments_id_fk" FOREIGN KEY ("moment_id") REFERENCES "public"."moments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moments" ADD CONSTRAINT "moments_ticker_symbols_symbol_fk" FOREIGN KEY ("ticker") REFERENCES "public"."symbols"("symbol") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protection_markets" ADD CONSTRAINT "protection_markets_moment_id_moments_id_fk" FOREIGN KEY ("moment_id") REFERENCES "public"."moments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference_prices" ADD CONSTRAINT "reference_prices_moment_id_moments_id_fk" FOREIGN KEY ("moment_id") REFERENCES "public"."moments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_entity" ON "audit_log" USING btree ("entity","entity_id");--> statement-breakpoint
CREATE INDEX "event_trades_user" ON "event_trades" USING btree ("user_pubkey");--> statement-breakpoint
CREATE INDEX "event_trades_moment_state" ON "event_trades" USING btree ("moment_id","state");--> statement-breakpoint
CREATE INDEX "moments_event_ts" ON "moments" USING btree ("event_ts");--> statement-breakpoint
CREATE INDEX "moments_ticker" ON "moments" USING btree ("ticker");--> statement-breakpoint
CREATE UNIQUE INDEX "protection_markets_moment_dir" ON "protection_markets" USING btree ("moment_id","direction");