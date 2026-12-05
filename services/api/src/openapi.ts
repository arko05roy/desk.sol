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
