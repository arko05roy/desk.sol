/**
 * Typed desk-api client (PRD E6 / Phase F). Types come from the same zod schemas that
 * generate docs/openapi.json, so client and server can't drift. Uses global fetch and
 * WebSocket (browsers, Node ≥ 22).
 *
 *   const api = deskApi("https://api.desk.sol");
 *   const q = await api.quote({ momentId, side: "UP", maxLossUsd: 25 });
 */
import type {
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

    /** WS /live. Returns a close function. */
    live(p: { symbols?: string[]; trade?: string }, onMessage: (m: LiveMessage) => void): () => void {
      const qs = new URLSearchParams();
      if (p.symbols?.length) qs.set("symbols", p.symbols.join(","));
      if (p.trade) qs.set("trade", p.trade);
      const ws = new WebSocket(`${base.replace(/^http/, "ws")}/live?${qs}`);
      ws.onmessage = (e) => onMessage(JSON.parse(String(e.data)) as LiveMessage);
      return () => ws.close();
    },
  };
}
export type DeskApi = ReturnType<typeof deskApi>;
