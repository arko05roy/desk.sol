/**
 * OpenAPI 3.1 contract for desk-api (PRD E6), generated from the zod schemas in
 * @desk/shared. Served at GET /openapi.json; a copy lives in docs/openapi.json and CI
 * fails if it drifts (`pnpm --filter @desk/api openapi`).
 */
import { z } from "zod";
import "@desk/shared"; // registers the schema ids
import { CAPS } from "@desk/shared";

const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` });
const json = (id: string) => ({ content: { "application/json": { schema: ref(id) } } });
const ok = (id: string, description = "OK") => ({ description, ...json(id) });
const err = (description: string) => ({ description, ...json("ApiError") });
const idParam = (name: string, description: string) => ({ name, in: "path", required: true, schema: { type: "string" }, description });

export function buildOpenApi() {
  const { schemas } = z.toJSONSchema(z.globalRegistry, {
    target: "draft-2020-12",
    uri: (id) => `#/components/schemas/${id}`,
    unrepresentable: "any",
  });
  for (const s of Object.values(schemas)) delete (s as { $schema?: string }).$schema;

  return {
    openapi: "3.1.0",
    info: {
      title: "desk-api",
      version: "0.1.0",
      description:
        "desk.sol event trades on Solana devnet. Money fields are decimal strings of mUSDC base units (6 dp). " +
        "The server never signs for the user: /trades/build returns an unsigned v0 transaction. " +
        "Every user-facing `error` / `reason` string is written to be shown as-is.",
    },
    servers: [{ url: "http://localhost:8080", description: "local" }],
    paths: {
      "/moments": {
        get: {
          summary: "Calendar: upcoming moments (or one ISO week)",
          parameters: [{ name: "week", in: "query", required: false, schema: { type: "string", pattern: "^\\d{4}-W\\d{2}$" }, description: "e.g. 2026-W50" }],
          responses: { 200: ok("MomentList"), 400: err("Bad week") },
        },
      },
      "/moments/{id}": {
        get: {
          summary: "One moment with expected-move evidence and date sources",
          parameters: [idParam("id", "Moment id, e.g. ORCL-2026Q4-EARN")],
          responses: { 200: ok("MomentDetail"), 404: err("No such moment") },
        },
      },
      "/quote": {
        post: {
          summary: "Quote a max loss on one side. Expires in 15 s.",
          requestBody: { required: true, ...json("QuoteRequest") },
          responses: {
            200: ok("Quote", "Quote. `tradable=false` / `indicative=true` means preview only."),
            400: err("Bad request"),
            404: err("No such moment"),
            422: err(`Max loss outside $${CAPS.minMaxLossUsd}–$${CAPS.maxLossPerTradeUsd}, not enough history, or trading closed`),
            503: err("Prices are paused"),
          },
        },
      },
      "/trades/build": {
        post: {
          summary: "Build the unsigned open transaction for a quote (one build per quote)",
          requestBody: { required: true, ...json("BuildTradeRequest") },
          responses: {
            200: ok("BuildTradeResponse", "Sign `tx` with the wallet, send it, then POST /trades/{id}/submitted"),
            400: err("Bad request"),
            404: err("Quote not found"),
            409: err("Not tradable right now (reason in `error`)"),
            410: err("Quote expired"),
            422: err("Not enough USDC in the wallet"),
            451: err("Not available in the user's country"),
          },
        },
      },
      "/trades/{id}/submitted": {
        post: {
          summary: "Report the signature of the sent open transaction",
          parameters: [idParam("id", "tradeId from /trades/build")],
          requestBody: { required: true, ...json("SubmittedRequest") },
          responses: { 200: ok("TradeView"), 400: err("Bad signature"), 404: err("No such trade") },
        },
      },
      "/trades": {
        get: {
          summary: "A wallet's trades, newest first (max 100)",
          parameters: [{ name: "user", in: "query", required: true, schema: { type: "string" } }],
          responses: { 200: ok("TradeList"), 400: err("user is required") },
        },
      },
      "/trades/{id}": {
        get: {
          summary: "One trade, reconciled with chain",
          parameters: [idParam("id", "Trade id")],
          responses: { 200: ok("TradeView"), 404: err("No such trade") },
        },
      },
      "/live": {
        get: {
          summary: "WebSocket. Query: symbols=AVGO,MU (max 20) & trade=<id>. Messages: LiveMessage.",
          description: "Upgrade to WebSocket. Prices every 2 s; the trade message is sent when the trade changes.",
          parameters: [
            { name: "symbols", in: "query", required: false, schema: { type: "string" } },
            { name: "trade", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { 101: { description: "Switching protocols. Each frame is a LiveMessage.", ...json("LiveMessage") } },
        },
      },
      "/health": { get: { summary: "Liveness", responses: { 200: ok("Health") } } },
      "/invariants": {
        get: { summary: "Latest max-loss invariant report", responses: { 200: ok("InvariantReport"), 503: err("No report yet") } },
      },
      "/status": { get: { summary: "Public status page data", responses: { 200: ok("StatusReport") } } },
      // ── v2: Hourly Up/Down and refunded trades (PRD v2 §7) ──
      "/hours": {
        get: {
          summary: "Timeline: current and upcoming hours per symbol",
          parameters: [
            { name: "symbols", in: "query", required: false, schema: { type: "string" }, description: "Comma-separated; default the Hourly symbols" },
            { name: "from", in: "query", required: false, schema: { type: "string" }, description: "ISO or unix seconds; default now − 1 h" },
            { name: "to", in: "query", required: false, schema: { type: "string" }, description: "ISO or unix seconds; default now + 3 h (max window 7 days)" },
          ],
          responses: { 200: ok("HourList"), 400: err("Bad window") },
        },
      },
      "/hours/{id}": {
        get: {
          summary: "One hour: rule, touch levels and markets, evidence once resolved",
          parameters: [idParam("id", "Hour id, e.g. NVDA-2026120517")],
          responses: { 200: ok("HourDetail"), 404: err("No such hour") },
        },
      },
      "/hourly/quote": {
        post: {
          summary: "Quote an Hourly Up/Down amount. Debit = amount. Expires in 15 s.",
          requestBody: { required: true, ...json("HourlyQuoteRequest") },
          responses: { 200: ok("HourlyQuote"), 400: err("Bad request"), 404: err("No such hour"), 409: err("Hour not open yet"), 422: err("Amount outside $1–$250 or hour closed") },
        },
      },
      "/hourly/build": {
        post: {
          summary: "Unsigned v0 tx: oracle price post + take_hour",
          requestBody: { required: true, ...json("BuildPositionRequest") },
          responses: { 200: ok("BuildPositionResponse"), 404: err("Quote not found"), 409: err("Not tradable now"), 410: err("Quote expired"), 422: err("Not enough USDC"), 451: err("Not available in this country") },
        },
      },
      "/refunded/quote": {
        post: {
          summary: "Quote a refunded trade: leverage, liquidation price, refund level and refund. Or a refusal with the reason.",
          requestBody: { required: true, ...json("RefundedQuoteRequest") },
          responses: {
            200: {
              description: "A quote, or `{tradable: false, reason}` when none can be sized",
              content: { "application/json": { schema: { oneOf: [ref("RefundedQuote"), ref("RefundedRefusal")] } } },
            },
            400: err("Bad request"),
            404: err("No such hour"),
            422: err("Amount outside $10–$250"),
          },
        },
      },
      "/refunded/prepare": {
        post: {
          summary: "Create this hour's touch market for the side if missing (server-signed). Idempotent.",
          requestBody: { required: true, ...json("PrepareRefundedRequest") },
          responses: { 200: ok("PrepareRefundedResponse"), 404: err("No such hour"), 409: err("Hour not open or refunded trades closed"), 503: err("Refunded trades paused") },
        },
      },
      "/refunded/build": {
        post: {
          summary: "Unsigned v0 tx: oracle price post + open_event_trade on the touch market + register_refunded_trade",
          requestBody: { required: true, ...json("BuildPositionRequest") },
          responses: { 200: ok("BuildPositionResponse"), 404: err("Quote not found"), 409: err("Not prepared or not tradable now"), 410: err("Quote expired"), 422: err("Not enough USDC"), 451: err("Not available in this country") },
        },
      },
      "/positions/{id}/submitted": {
        post: {
          summary: "Record the signature of a built Hourly or refunded position",
          parameters: [idParam("id", "Position id (the quote id)")],
          requestBody: { required: true, ...json("SubmittedRequest") },
          responses: { 200: ok("PositionView"), 400: err("Bad signature"), 404: err("No such position") },
        },
      },
      "/positions": {
        get: {
          summary: "A wallet's Hourly positions and refunded trades",
          parameters: [{ name: "user", in: "query", required: true, schema: { type: "string" } }],
          responses: { 200: ok("PositionList"), 400: err("user is required") },
        },
      },
      "/positions/{id}": {
        get: {
          summary: "One Hourly position or refunded trade, reconciled with the chain",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
          responses: { 200: ok("PositionView"), 404: err("no such position") },
        },
      },
      "/positions/{id}/close": {
        post: {
          summary: "Close a refunded trade early: unsigned transaction for the user to sign",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
          requestBody: { required: true, ...json("CloseRequest") },
          responses: { 200: ok("CloseResponse"), 404: err("no such position"), 409: err("Already closed") },
        },
      },
      "/refunded/window": {
        post: {
          summary: "The symbol's current refund window (created on first use). Use its hourId with /refunded/*.",
          requestBody: { required: true, ...json("RefundWindowRequest") },
          responses: { 200: ok("RefundWindow"), 404: err("No such symbol"), 409: err("Prices paused or window closed"), 503: err("Paused or busy; retry") },
        },
      },
      "/perps/markets": { get: { summary: "Every perp market on the sim with its live price and limits", responses: { 200: ok("PerpMarketList") } } },
      "/perps/quote": {
        post: {
          summary: "Numbers for a plain perp position, exactly as the sim computes them",
          requestBody: { required: true, ...json("PerpQuoteRequest") },
          responses: { 200: ok("PerpQuote", "`tradable=false` with a reason when it can't open now"), 404: err("No such symbol"), 422: err("Amount or leverage out of range") },
        },
      },
      "/perps/build": {
        post: {
          summary: "Unsigned open transaction for a plain perp (the user owns the position)",
          requestBody: { required: true, ...json("PerpBuildRequest") },
          responses: {
            200: ok("PerpBuildResponse", "Sign `tx`, send it, then POST /perps/{id}/submitted"),
            409: err("Not tradable right now (reason in `error`)"),
            422: err("Out of range, or not enough USDC"),
            451: err("Not available in the user's country"),
          },
        },
      },
      "/perps/{id}/submitted": {
        post: {
          summary: "Report the signature of the sent open transaction",
          parameters: [idParam("id", "Trade id")],
          requestBody: { required: true, ...json("SubmittedRequest") },
          responses: { 200: ok("PerpTradeView"), 404: err("No such trade") },
        },
      },
      "/perps/{id}/close": {
        post: {
          summary: "Unsigned close transaction for an open perp",
          parameters: [idParam("id", "Trade id")],
          requestBody: { required: true, ...json("CloseRequest") },
          responses: { 200: ok("CloseResponse"), 404: err("No such trade"), 409: err("Not open") },
        },
      },
      "/perps/{id}/closed": {
        post: {
          summary: "Report the signature of the sent close transaction; records the payout",
          parameters: [idParam("id", "Trade id")],
          requestBody: { required: true, ...json("SubmittedRequest") },
          responses: { 200: ok("PerpTradeView"), 404: err("No such trade") },
        },
      },
      "/perps/positions": {
        get: {
          summary: "A wallet's perp trades, newest first (live P&L at the mark)",
          parameters: [{ name: "user", in: "query", required: true, schema: { type: "string" } }],
          responses: { 200: ok("PerpTradeList"), 400: err("user is required") },
        },
      },
      "/stocks": {
        get: {
          summary: "Devnet test stock tokens of the 59 Trade-tab markets, with live price and the wallet's holdings",
          parameters: [{ name: "user", in: "query", required: false, schema: { type: "string" } }],
          responses: { 200: ok("StockList"), 503: err("desk_spot not set up") },
        },
      },
      "/stocks/quote": {
        post: {
          summary: "Price a buy (USD in) or sell (tokens in) at the Phoenix mark ± spread",
          requestBody: { required: true, ...json("StockQuoteRequest") },
          responses: { 200: ok("StockQuote", "`tradable=false` with a reason when it can't fill now"), 404: err("No such symbol"), 422: err("Amount out of range") },
        },
      },
      "/stocks/build": {
        post: {
          summary: "Build the one-signature buy or sell transaction (oracle price post pre-signed)",
          requestBody: { required: true, ...json("StockBuildRequest") },
          responses: { 200: ok("StockBuildResponse", "Sign `tx` and send it"), 409: err("Not tradable now"), 451: err("Region blocked") },
        },
      },
      "/earn": {
        get: {
          summary: "Holder vaults: deposits, hedge, funding, refund costs, net and APY so far per symbol, plus the wallet's position",
          parameters: [{ name: "user", in: "query", required: false, schema: { type: "string" } }],
          responses: { 200: ok("EarnList") },
        },
      },
      "/earn/build": {
        post: {
          summary: "Preview or build an Earn deposit (tokens) or withdrawal (% of your position)",
          requestBody: { required: true, ...json("EarnBuildRequest") },
          responses: { 200: ok("EarnBuildResponse", "Sign `tx` (null for a preview) and send it"), 404: err("No such vault"), 409: err("Nothing to withdraw"), 451: err("Region blocked") },
        },
      },
      "/vault": { get: { summary: "Public vault report: LP P&L and fees per symbol, session and weekend", responses: { 200: ok("VaultReport"), 503: err("No report yet") } } },
      "/resolutions": {
        get: {
          summary: "Public resolver log with evidence",
          parameters: [{ name: "limit", in: "query", required: false, schema: { type: "integer", maximum: 500, default: 100 } }],
          responses: { 200: ok("ResolutionList") },
        },
      },
    },
    components: { schemas },
  };
}
