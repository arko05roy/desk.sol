CREATE TABLE "indexer_cursors" (
	"name" text PRIMARY KEY NOT NULL,
	"signature" text NOT NULL,
	"slot" bigint NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_posts" (
	"id" serial PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"market" text NOT NULL,
	"price_e8" bigint NOT NULL,
	"phoenix_ts" bigint NOT NULL,
	"mainnet_slot" bigint NOT NULL,
	"tx" text NOT NULL,
	"devnet_slot" bigint NOT NULL,
	"block_time" timestamp with time zone NOT NULL,
	"seq" bigint NOT NULL,
	"applied" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "symbols" ADD COLUMN "asset_class" text DEFAULT 'equities' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "price_posts_tx_market" ON "price_posts" USING btree ("tx","market");--> statement-breakpoint
CREATE INDEX "price_posts_symbol_time" ON "price_posts" USING btree ("symbol","block_time");