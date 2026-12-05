CREATE TABLE "hour_positions" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"user_pubkey" text NOT NULL,
	"hour_id" text NOT NULL,
	"side" "side" NOT NULL,
	"amount" bigint NOT NULL,
	"nonce" bigint NOT NULL,
	"pda" text NOT NULL,
	"perp_position" text,
	"quote" jsonb NOT NULL,
	"state" text NOT NULL,
	"open_tx" text,
	"tokens" bigint,
	"debit" bigint,
	"payout" bigint,
	"pnl" bigint,
	"refunded" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "symbols" ADD COLUMN "hour_lookup_table" text;--> statement-breakpoint
ALTER TABLE "hour_positions" ADD CONSTRAINT "hour_positions_hour_id_hours_id_fk" FOREIGN KEY ("hour_id") REFERENCES "public"."hours"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hour_positions_user" ON "hour_positions" USING btree ("user_pubkey","created_at");--> statement-breakpoint
CREATE INDEX "hour_positions_hour" ON "hour_positions" USING btree ("hour_id");