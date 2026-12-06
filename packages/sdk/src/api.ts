/**
 * Typed desk-api client (PRD E6 / Phase F). Types come from the same zod schemas that
 * generate docs/openapi.json, so client and server can't drift. Uses global fetch and
 * WebSocket (browsers, Node ≥ 22).
 *
 *   const api = deskApi("https://api.desk.sol");
 *   const q = await api.quote({ momentId, side: "UP", maxLossUsd: 25 });
 */
import type {
  CloseResponse,
  PerpBuildRequest,
  StockBuildRequest,
  EarnBuildRequest,
  MarginBuildRequest,
  MarginBuildResponse,
  MarginCloseRequest,
  MarginList,
  EarnBuildResponse,
  EarnList,
  StockBuildResponse,
  StockList,
  StockQuote,
  StockQuoteRequest,
  PerpBuildResponse,
  PerpMarketList,
  PerpQuote,
  PerpQuoteRequest,
  PerpTradeList,
  PerpTradeView,
  RefundWindow,
  BuildPositionRequest,
  BuildPositionResponse,
  HourDetail,
  HourlyQuote,
  HourlyQuoteRequest,
  HourLiveMessage,
  HourView,
  PositionView,
  PrepareRefundedRequest,
  PrepareRefundedResponse,
  RefundedQuote,
  RefundedQuoteRequest,
  RefundedRefusal,
  VaultReport,
  BuildTradeRequest,
  BuildTradeResponse,
  LiveMessage,
  MomentDetail,
  MomentView,
  Quote,
  QuoteRequest,
  ResolutionList,
  StatusReport,
  TradeView,
} from "@desk/shared";

/** A non-2xx answer. `message` is the server's user-facing text. */
export class DeskApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "DeskApiError";
  }
}

export function deskApi(baseUrl: string, init: { fetch?: typeof fetch; headers?: Record<string, string> } = {}) {
  const base = baseUrl.replace(/\/$/, "");
  const f = init.fetch ?? fetch;

  async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const res = await f(base + path, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (!res.ok) throw new DeskApiError(res.status, data.error ?? `HTTP ${res.status}`, data.code);
    return data as T;
  }
  const enc = encodeURIComponent;

  return {
    moments: (week?: string) =>
      call<{ moments: MomentView[] }>("GET", `/moments${week ? `?week=${enc(week)}` : ""}`).then((r) => r.moments),
    moment: (id: string) => call<MomentDetail>("GET", `/moments/${enc(id)}`),
    quote: (req: QuoteRequest) => call<Quote>("POST", "/quote", req),
    /** Unsigned v0 tx (base64). Sign + send with the wallet, then call `submitted`. */
    buildTrade: (req: BuildTradeRequest) => call<BuildTradeResponse>("POST", "/trades/build", req),
    submitted: (tradeId: string, signature: string) =>
      call<TradeView>("POST", `/trades/${enc(tradeId)}/submitted`, { signature }),
    trades: (user: string) => call<{ trades: TradeView[] }>("GET", `/trades?user=${enc(user)}`).then((r) => r.trades),
    trade: (id: string) => call<TradeView>("GET", `/trades/${enc(id)}`),
    status: () => call<StatusReport>("GET", "/status"),
    resolutions: (limit?: number) => call<ResolutionList>("GET", `/resolutions${limit ? `?limit=${limit}` : ""}`).then((r) => r.resolutions),

    // ── v2: Hourly Up/Down and refunded trades ──
    hours: (p: { symbols?: string[]; from?: string; to?: string } = {}) => {
      const qs = new URLSearchParams();
      if (p.symbols?.length) qs.set("symbols", p.symbols.join(","));
      if (p.from) qs.set("from", p.from);
      if (p.to) qs.set("to", p.to);
      return call<{ hours: HourView[] }>("GET", `/hours${qs.size ? `?${qs}` : ""}`).then((r) => r.hours);
    },
    hour: (id: string) => call<HourDetail>("GET", `/hours/${enc(id)}`),
    hourlyQuote: (req: HourlyQuoteRequest) => call<HourlyQuote>("POST", "/hourly/quote", req),
    /** Unsigned v0 tx (base64). Sign + send with the wallet, then call `positionSubmitted`. */
    buildHourly: (req: BuildPositionRequest) => call<BuildPositionResponse>("POST", "/hourly/build", req),
    /** A quote, or `{tradable: false, reason}` when no refunded trade can be sized. */
    refundedQuote: (req: RefundedQuoteRequest) => call<RefundedQuote | RefundedRefusal>("POST", "/refunded/quote", req),
    /** Creates the hour's touch market for the side if missing (≈ 2–5 s). Quote again after. */
    prepareRefunded: (req: PrepareRefundedRequest) => call<PrepareRefundedResponse>("POST", "/refunded/prepare", req),
    buildRefunded: (req: BuildPositionRequest) => call<BuildPositionResponse>("POST", "/refunded/build", req),
    positionSubmitted: (positionId: string, signature: string) =>
      call<PositionView>("POST", `/positions/${enc(positionId)}/submitted`, { signature }),
    position: (id: string) => call<PositionView>("GET", `/positions/${enc(id)}`),
    positions: (user: string) => call<{ positions: PositionView[] }>("GET", `/positions?user=${enc(user)}`).then((r) => r.positions),
    vault: () => call<VaultReport>("GET", "/vault"),
    /** Close a refunded trade early: unsigned tx for the user to sign and send. */
    closePosition: (id: string, user: string) => call<CloseResponse>("POST", `/positions/${enc(id)}/close`, { user }),
    /** The symbol's current refund window (created on first use); then /refunded/quote with its hourId. */
    refundWindow: (symbol: string) => call<RefundWindow>("POST", "/refunded/window", { symbol }),

    // ── Trade tab: plain perps (PRD V8.3) ──
    perpMarkets: () => call<PerpMarketList>("GET", "/perps/markets"),
    perpQuote: (req: PerpQuoteRequest) => call<PerpQuote>("POST", "/perps/quote", req),
    buildPerp: (req: PerpBuildRequest) => call<PerpBuildResponse>("POST", "/perps/build", req),
    perpSubmitted: (id: string, signature: string) => call<PerpTradeView>("POST", `/perps/${enc(id)}/submitted`, { signature }),
    coverQuote: (tradeId: string) => call<CoverQuote>("POST", "/cover/quote", { tradeId }),
    buildCover: (quoteId: string, user: string) => call<{ cover: string; tx: string }>("POST", "/cover/build", { quoteId, user }),
    covers: (user: string) => call<{ covers: CoverView[] }>("GET", `/cover?user=${enc(user)}`),
    phoenixPositions: (wallet: string) => call<{ wallet: string; positions: PhoenixPositionView[] }>("GET", `/cover/phoenix?wallet=${enc(wallet)}`),
    closePerp: (id: string, user: string) => call<CloseResponse>("POST", `/perps/${enc(id)}/close`, { user }),
    perpClosed: (id: string, signature: string) => call<PerpTradeView>("POST", `/perps/${enc(id)}/closed`, { signature }),
    perpPositions: (user: string) => call<PerpTradeList>("GET", `/perps/positions?user=${enc(user)}`).then((r) => r.trades),

    // ── Stocks: devnet test tokens (PRD-stocks S1) ──
    stocks: (user?: string | null) => call<StockList>("GET", user ? `/stocks?user=${enc(user)}` : "/stocks"),
    stockQuote: (req: StockQuoteRequest) => call<StockQuote>("POST", "/stocks/quote", req),
    buildStock: (req: StockBuildRequest) => call<StockBuildResponse>("POST", "/stocks/build", req),
    earn: (user?: string | null) => call<EarnList>("GET", user ? `/earn?user=${enc(user)}` : "/earn"),
    buildEarn: (req: EarnBuildRequest) => call<EarnBuildResponse>("POST", "/earn/build", req),
    /** Trade from Earn: Earn shares as margin. */
    buildMargin: (req: MarginBuildRequest) => call<MarginBuildResponse>("POST", "/earn/margin/build", req),
    marginTrades: (user: string) => call<MarginList>("GET", `/earn/margin?user=${enc(user)}`),
    closeMargin: (req: MarginCloseRequest) => call<{ tx: string; settle: boolean }>("POST", "/earn/margin/close", req),

    /** WS /live. `hour` adds Up/Down prices and the countdown for that hour. Returns a close function. */
    live(p: { symbols?: string[]; trade?: string; hour?: string }, onMessage: (m: LiveMessage | HourLiveMessage) => void): () => void {
      const qs = new URLSearchParams();
      if (p.symbols?.length) qs.set("symbols", p.symbols.join(","));
      if (p.trade) qs.set("trade", p.trade);
      if (p.hour) qs.set("hour", p.hour);
      const ws = new WebSocket(`${base.replace(/^http/, "ws")}/live?${qs}`);
      ws.onmessage = (e) => onMessage(JSON.parse(String(e.data)) as LiveMessage | HourLiveMessage);
      return () => ws.close();
    },
  };
}
export type DeskApi = ReturnType<typeof deskApi>;

// ─── v4 cover ───────────────────────────────────────────────────────────────────────────
export interface CoverQuote {
  tradeId: string;
  symbol: string;
  side: "UP" | "DOWN";
  liqPrice: number;
  level: number;
  windowEnd: string;
  protectable: boolean;
  reason?: string;
  quoteId?: string;
  /** Base units. */
  premium?: string;
  refund?: string;
}
export interface CoverView {
  cover: string;
  position: string;
  side: "UP" | "DOWN";
  level: number;
  liqPrice: number;
  premium: string;
  refund: string;
  payout: string;
  state: "OPEN" | "PAID";
  openedAt: string;
}
export interface PhoenixPositionView {
  symbol: string;
  side: "UP" | "DOWN";
  entryPrice: number;
  liqPrice: number | null;
  value: number | null;
  /** Phoenix mark price now, for distance to liquidation and move since entry. */
  markPrice: number | null;
  /** Margin this position uses on Phoenix (its share of the account's initial margin). */
  margin: number | null;
  protectable: false;
  reason: string;
}
