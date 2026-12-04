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

/** Every Phoenix equity/ETF market, mirrored by market-sync. */
export const symbols = pgTable("symbols", {
  symbol: text("symbol").primaryKey(),
  name: text("name").notNull(),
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
