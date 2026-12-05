/**
 * Postgres schema (PRD §5.1), Drizzle. Money is stored as bigint base units (6 dp),
 * never floats. Timestamps are timestamptz. Every external fact we act on keeps its
 * evidence (source, URL, raw value) next to it.
 */
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const money = (name: string) => bigint(name, { mode: "bigint" });

export const momentKind = pgEnum("moment_kind", ["EARNINGS"]);
export const momentStatus = pgEnum("moment_status", ["UPCOMING", "OPEN", "LIVE", "CLOSED", "RESOLVED", "CANCELLED"]);
export const reportTiming = pgEnum("report_timing", ["BMO", "AMC", "UNKNOWN"]);
export const protectionDirection = pgEnum("protection_direction", ["GAP_UP", "GAP_DOWN"]);
export const resolutionSide = pgEnum("resolution_side", ["YES", "NO"]);
export const side = pgEnum("side", ["UP", "DOWN"]);
export const tradeState = pgEnum("trade_state", ["QUOTED", "SIGNED", "OPEN", "LIVE", "CLOSING", "SETTLED", "FAILED_REFUNDED"]);
export const refKind = pgEnum("ref_kind", ["OPEN", "CLOSE"]);

/** Every listed Phoenix market (equities/ETFs, commodities, FX), mirrored by market-sync. */
export const symbols = pgTable("symbols", {
  symbol: text("symbol").primaryKey(),
  name: text("name").notNull(),
  /** "equities" (incl. ETFs) | "commodities" | "fx". */
  assetClass: text("asset_class").notNull().default("equities"),
  /** v2: the symbol's address lookup table (accounts every hour shares), made on first use. */
  hourLookupTable: text("hour_lookup_table"),
  /** Phoenix classifications, e.g. ["etf"]. */
  classifications: text("classifications").array().notNull().default([]),
  phoenixMarket: text("phoenix_market").notNull(),
  maxLeverageBps: integer("max_leverage_bps").notNull(),
  mmBps: integer("mm_bps").notNull(),
  takerFeeBps: integer("taker_fee_bps").notNull(),
  /** Listed and priced on the sim. False = hidden. */
  active: boolean("active").notNull(),
  /** SEC CIK, when the issuer files with EDGAR. */
  cik: text("cik"),
  /** Median earnings reaction blended with realized vol, bps. Null = not enough history. */
  expectedMoveBps: integer("expected_move_bps"),
  expectedMoveEvidence: jsonb("expected_move_evidence"),
  expectedMoveAt: ts("expected_move_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const moments = pgTable(
  "moments",
  {
    /** e.g. ORCL-2026Q4-EARN (calendar quarter of the report date). */
    id: text("id").primaryKey(),
    ticker: text("ticker")
      .notNull()
      .references(() => symbols.symbol),
    kind: momentKind("kind").notNull().default("EARNINGS"),
    /** Report date, US/Eastern calendar day. */
    eventDate: date("event_date", { mode: "string" }).notNull(),
    timing: reportTiming("timing").notNull(),
    eventTs: ts("event_ts").notNull(),
    windowOpenTs: ts("window_open_ts").notNull(),
    windowCloseTs: ts("window_close_ts").notNull(),
    /** Snapshot when the moment was last synced. Null = not tradable. */
    expectedMoveBps: integer("expected_move_bps"),
    ruleText: text("rule_text").notNull(),
    priceSource: text("price_source").notNull(),
    status: momentStatus("status").notNull().default("UPCOMING"),
    /** Trading opens only when true. */
    dateConfirmed: boolean("date_confirmed").notNull().default(false),
    /** How it was confirmed: press release headline + URL, or an admin override. */
    confirmation: jsonb("confirmation"),
    /** Raw dates seen per source, e.g. {nasdaq: "2026-12-17", phoenix: "2026-12-23"}. */
    sources: jsonb("sources").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("moments_event_ts").on(t.eventTs), index("moments_ticker").on(t.ticker)],
);

export const protectionMarkets = pgTable(
  "protection_markets",
  {
    id: serial("id").primaryKey(),
    momentId: text("moment_id")
      .notNull()
      .references(() => moments.id),
    direction: protectionDirection("direction").notNull(),
    thresholdBps: integer("threshold_bps").notNull(),
    pmMarket: text("pm_market").notNull().unique(),
    lookupTable: text("lookup_table"),
    endTs: ts("end_ts").notNull(),
    seededUsdc: money("seeded_usdc").notNull(),
    resolution: resolutionSide("resolution"),
    resolutionTx: text("resolution_tx"),
    evidence: jsonb("evidence"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("protection_markets_moment_dir").on(t.momentId, t.direction)],
);

export const eventTrades = pgTable(
  "event_trades",
  {
    id: text("id").primaryKey(),
    userPubkey: text("user_pubkey").notNull(),
    momentId: text("moment_id")
      .notNull()
      .references(() => moments.id),
    side: side("side").notNull(),
    nonce: money("nonce").notNull(),
    maxLoss: money("max_loss").notNull(),
    margin: money("margin").notNull(),
    premium: money("premium").notNull(),
    notional: money("notional").notNull(),
    leverageBps: integer("leverage_bps").notNull(),
    routerTradePda: text("router_trade_pda").unique(),
    perpPositionRef: text("perp_position_ref"),
    yesTokens: money("yes_tokens"),
    debit: money("debit"),
    state: tradeState("state").notNull().default("QUOTED"),
    openTx: text("open_tx"),
    closeTx: text("close_tx"),
    claimTx: text("claim_tx"),
    /** returned − debit, base units. */
    realizedPnl: money("realized_pnl"),
    createdAt: ts("created_at").notNull().defaultNow(),
    settledAt: ts("settled_at"),
  },
  (t) => [index("event_trades_user").on(t.userPubkey), index("event_trades_moment_state").on(t.momentId, t.state)],
);

export const referencePrices = pgTable(
  "reference_prices",
  {
    momentId: text("moment_id")
      .notNull()
      .references(() => moments.id),
    kind: refKind("kind").notNull(),
    /** 8 dp. */
    priceE8: money("price_e8").notNull(),
    source: text("source").notNull(),
    /** Mainnet slot observed with the price (evidence). */
    slot: money("slot"),
    ts: ts("ts").notNull(),
  },
  (t) => [primaryKey({ columns: [t.momentId, t.kind] })],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: serial("id").primaryKey(),
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    payload: jsonb("payload"),
    tx: text("tx"),
    actor: text("actor").notNull(),
    ts: ts("ts").notNull().defaultNow(),
  },
  (t) => [index("audit_log_entity").on(t.entity, t.entityId)],
);

/**
 * Every oracle-signed `post_prices` entry that landed on-chain (relay rounds and the price
 * posts carried inside user transactions), indexed from the oracle key's signatures.
 * Hourly and touch markets resolve from these rows (PRD v2 §3.1.2, §3.2.2).
 */
export const pricePosts = pgTable(
  "price_posts",
  {
    id: serial("id").primaryKey(),
    symbol: text("symbol").notNull(),
    /** Sim market account the entry was posted to. */
    market: text("market").notNull(),
    priceE8: money("price_e8").notNull(),
    /** Phoenix stats timestamp carried in the post (unix seconds). */
    phoenixTs: bigint("phoenix_ts", { mode: "number" }).notNull(),
    /** Phoenix mainnet slot observed in the same relay round. */
    mainnetSlot: money("mainnet_slot").notNull(),
    tx: text("tx").notNull(),
    devnetSlot: money("devnet_slot").notNull(),
    blockTime: ts("block_time").notNull(),
    /** Chain order: slot, then position in the indexer's oldest-first walk, then entry. */
    seq: money("seq").notNull(),
    /** True when the program applied it (newer than the market's last applied post);
     *  false = skipped as stale, so the sim never priced on it. */
    applied: boolean("applied").notNull(),
  },
  (t) => [
    uniqueIndex("price_posts_tx_market").on(t.tx, t.market),
    index("price_posts_symbol_time").on(t.symbol, t.blockTime),
  ],
);

/** Resume points for chain indexers (e.g. "price-posts" → last processed signature). */
export const indexerCursors = pgTable("indexer_cursors", {
  name: text("name").primaryKey(),
  signature: text("signature").notNull(),
  slot: money("slot").notNull(),
  /** Indexer-specific state; price-posts keeps {market: last applied publish_ts}. */
  state: jsonb("state").notNull().default({}),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * One symbol × one hour (PRD v2 §3.1, §6.1). Id `{SYMBOL}-{YYYYMMDDHH}` (UTC start). The chain
 * (HourBook, pm-AMM markets) is the source of truth; this row carries the schedule, the
 * published rule, and the resolution evidence.
 */
export const hours = pgTable(
  "hours",
  {
    id: text("id").primaryKey(),
    /** HOURLY (Up/Down market) | REFUND (refund window only, no Up/Down market; PRD V8). */
    kind: text("kind").notNull().default("HOURLY"),
    symbol: text("symbol").notNull(),
    assetClass: text("asset_class").notNull(),
    hourStart: ts("hour_start").notNull(),
    endTs: ts("end_ts").notNull(),
    /** OPEN | CLOSED | REOPEN (@desk/shared hourSession). */
    session: text("session").notNull(),
    sessionFlags: integer("session_flags").notNull().default(0),
    /** Off-hours price bound, bps from the last session price (1 / max leverage). */
    boundBps: integer("bound_bps").notNull(),
    busyLabel: text("busy_label"),
    ruleText: text("rule_text").notNull(),
    /** CREATING → OPEN → LP_WITHDRAWN → RESOLVED → LP_RECLAIMED; SKIPPED if never created. */
    state: text("state").notNull(),
    skipReason: text("skip_reason"),
    marketId: money("market_id"),
    updownMarket: text("updown_market"),
    hourBook: text("hour_book"),
    createTx: text("create_tx"),
    seededUsdc: money("seeded_usdc"),
    /** From the HourBook (the sim price after the post in the creation tx). */
    openPriceE8: money("open_price_e8"),
    openPublishTs: bigint("open_publish_ts", { mode: "number" }),
    downLevelE8: money("down_level_e8"),
    upLevelE8: money("up_level_e8"),
    touchDownMarket: text("touch_down_market"),
    touchUpMarket: text("touch_up_market"),
    resolutionUpdown: resolutionSide("resolution_updown"),
    resolutionTouchDown: resolutionSide("resolution_touch_down"),
    resolutionTouchUp: resolutionSide("resolution_touch_up"),
    evidence: jsonb("evidence"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("hours_symbol_start").on(t.symbol, t.hourStart), index("hours_state").on(t.state), index("hours_end").on(t.endTs)],
);

/** The LP key's money in and out of every hour and touch market (PRD v2 §4 "vault"). */
export const vaultLedger = pgTable(
  "vault_ledger",
  {
    id: serial("id").primaryKey(),
    hourId: text("hour_id").references(() => hours.id),
    market: text("market").notNull(),
    /** SEED | WITHDRAW | REDEEM | CLAIM | RESIDUAL */
    kind: text("kind").notNull(),
    /** USDC into the LP wallet (+) or out of it (−), base units. */
    usdcDelta: money("usdc_delta").notNull(),
    /** Outcome tokens moved, e.g. {yes: "123", no: "0"}. */
    tokens: jsonb("tokens"),
    tx: text("tx").notNull(),
    ts: ts("ts").notNull().defaultNow(),
  },
  (t) => [index("vault_ledger_hour").on(t.hourId), uniqueIndex("vault_ledger_tx_market_kind").on(t.tx, t.market, t.kind)],
);

/**
 * v2 positions (PRD v2 §7): Hourly (`HourPosition` on chain) and refunded trades (`EventTrade`
 * + `RefundLink`). Id = the quote id. The chain is the source of truth; rows are reconciled.
 */
export const hourPositions = pgTable(
  "hour_positions",
  {
    id: text("id").primaryKey(),
    /** HOURLY | REFUNDED */
    kind: text("kind").notNull(),
    userPubkey: text("user_pubkey").notNull(),
    hourId: text("hour_id")
      .notNull()
      .references(() => hours.id),
    side: side("side").notNull(),
    amount: money("amount").notNull(),
    nonce: money("nonce").notNull(),
    /** HourPosition (Hourly) or EventTrade (refunded) PDA. */
    pda: text("pda").notNull(),
    /** Refunded: sim position. */
    perpPosition: text("perp_position"),
    /** The quote the build used (leverage, margin, refund, level …). */
    quote: jsonb("quote").notNull(),
    /** QUOTED → SIGNED → LIVE → CLOSING → SETTLED | FAILED */
    state: text("state").notNull(),
    openTx: text("open_tx"),
    tokens: money("tokens"),
    debit: money("debit"),
    payout: money("payout"),
    pnl: money("pnl"),
    refunded: boolean("refunded"),
    createdAt: ts("created_at").notNull().defaultNow(),
    settledAt: ts("settled_at"),
  },
  (t) => [index("hour_positions_user").on(t.userPubkey, t.createdAt), index("hour_positions_hour").on(t.hourId)],
);

/** Plain perps the user opened from the Trade tab (PRD V8.3): the user owns the sim position. */
export const perpTrades = pgTable(
  "perp_trades",
  {
    id: text("id").primaryKey(),
    userPubkey: text("user_pubkey").notNull(),
    symbol: text("symbol").notNull(),
    side: side("side").notNull(),
    nonce: money("nonce").notNull(),
    /** Sim position PDA [position, owner, nonce]. */
    position: text("position").notNull(),
    margin: money("margin").notNull(),
    leverageBps: integer("leverage_bps").notNull(),
    notional: money("notional").notNull(),
    entryPriceE8: money("entry_price_e8"),
    /** QUOTED → SIGNED → LIVE → CLOSED | LIQUIDATED | FAILED */
    state: text("state").notNull(),
    openTx: text("open_tx"),
    closeTx: text("close_tx"),
    payout: money("payout"),
    pnl: money("pnl"),
    createdAt: ts("created_at").notNull().defaultNow(),
    closedAt: ts("closed_at"),
  },
  (t) => [index("perp_trades_user").on(t.userPubkey, t.createdAt), index("perp_trades_state").on(t.state), uniqueIndex("perp_trades_position").on(t.position)],
);
