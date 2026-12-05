/**
 * E3 check: one complete moment on devnet, minutes long, through the real services.
 *
 *   market-creator → reference OPEN → 2 trades via the API (/quote → /trades/build → sign →
 *   /submitted) → scripted +8% gap (sim-oracle-driver) → reference CLOSE → keeper closes →
 *   resolver resolves both markets with evidence → claimer → invariant → API shows SETTLED.
 *
 * The moment is a labelled test row (sources.test) and is set CANCELLED at the end so it
 * never shows in the product. Needs: Postgres + Redis up, keys/, LP with ≥ $30 mUSDC.
 *
 *   RESOLVE_BUFFER_S=60 PROTECTION_SEED_USD=100 tsx scripts/e3-cycle.ts
 */
import { eq } from "@desk/db";
import {
  createKeyPairFromBytes,
  getBase64Encoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionDecoder,
  signTransaction,
} from "@solana/kit";
import { readFileSync } from "node:fs";
import { buildServer, createDeps } from "@desk/api";
import { moments, protectionMarkets } from "@desk/db";
import { createCtx, driveOracle, INVARIANT_KEY, relayRound, tick } from "@desk/workers";
import { rpc } from "./lib/kit.js";

const SYMBOL = process.env.E3_SYMBOL ?? "NVDA";
const MOMENT_ID = `${SYMBOL}-2099Q4-EARN`;
const MIN = 60_000;
const results: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
  console.log(results.at(-1));
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ctx = await createCtx();
const deps = await createDeps();
const api = await buildServer(deps);
const call = async <T>(method: "GET" | "POST", url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const r = await api.inject({ method, url, payload: body as object });
  return { status: r.statusCode, json: r.json() as T };
};

// 0. Serverless mode (docs/deploy-vercel.md): no relay loop. Opens carry their own price
// post (oracle co-signed), each tick relays before priced jobs. The price follows the live
// Phoenix mark until the scripted gap at the event.
await driveOracle(SYMBOL, "clear");
const serverless = { refreshPrices: () => relayRound(), refreshEveryS: 30 };

// 1. A short, confirmed test moment. Trading open → close−10 min, so close = open + 13 min.
const t0 = Date.now();
const open = new Date(t0 + 1.5 * MIN);
const event = new Date(open.getTime() + 2.5 * MIN);
const close = new Date(open.getTime() + 13 * MIN);
await ctx.db.delete(protectionMarkets).where(eq(protectionMarkets.momentId, MOMENT_ID)).catch(() => {});
await ctx.db
  .insert(moments)
  .values({
    id: MOMENT_ID, ticker: SYMBOL, kind: "EARNINGS", eventDate: event.toISOString().slice(0, 10), timing: "AMC",
    eventTs: event, windowOpenTs: open, windowCloseTs: close, expectedMoveBps: 500, ruleText: "",
    priceSource: "sim-override", status: "UPCOMING", dateConfirmed: true,
    confirmation: { method: "admin", source: "scripts/e3-cycle.ts", by: "e3-cycle" }, sources: { test: "e3-cycle" },
  })
  .onConflictDoUpdate({
    target: moments.id,
    set: { eventTs: event, windowOpenTs: open, windowCloseTs: close, status: "UPCOMING", dateConfirmed: true, expectedMoveBps: 500 },
  });

// 2. market-creator.
await tick(ctx, serverless);
const pms = await ctx.db.select().from(protectionMarkets).where(eq(protectionMarkets.momentId, MOMENT_ID));
check("market-creator made GAP_UP and GAP_DOWN with lookup tables", pms.length === 2 && pms.every((p) => p.lookupTable), pms.map((p) => `${p.direction} ${p.pmMarket}`).join(", "));
const [mrow] = await ctx.db.select().from(moments).where(eq(moments.id, MOMENT_ID));
check("rule text published with the threshold before trading opens", /5\.00%/.test(mrow!.ruleText) && Date.now() < open.getTime(), mrow!.ruleText.slice(0, 90) + "…");

// 3. Window opens: reference OPEN, then two trades through the API.
while (Date.now() < open.getTime() + 5_000) await sleep(2_000);
await tick(ctx, serverless);
const lpBytes = Uint8Array.from(JSON.parse(readFileSync(new URL("../keys/lp.json", import.meta.url), "utf8")) as number[]);
const lp = await createKeyPairFromBytes(lpBytes);
const lpAddr = (await import("@solana/kit")).getAddressFromPublicKey;
const user = await lpAddr(lp.publicKey);

const tradeIds: string[] = [];
for (const [side, maxLossUsd] of [["UP", 15], ["DOWN", 12]] as const) {
  const q = await call<{ id: string; tradable: boolean; reason: string | null; indicative: boolean; leverage: number }>("POST", "/quote", { momentId: MOMENT_ID, side, maxLossUsd });
  check(`quote ${side} $${maxLossUsd} is live and tradable`, q.status === 200 && q.json.tradable && !q.json.indicative, `${q.status} lev ${q.json.leverage} ${q.json.reason ?? ""}`);
  const b = await call<{ tradeId: string; tx: string; error?: string }>("POST", "/trades/build", { quoteId: q.json.id, user });
  if (b.status !== 200) {
    check(`build ${side}`, false, `${b.status} ${b.json.error}`);
    continue;
  }
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(b.json.tx)) as { signatures: Record<string, Uint8Array | null> };
  const presigned = Object.entries(tx.signatures).filter(([, v]) => v && v.some((x) => x !== 0)).map(([k]) => k);
  check(`build ${side}: only the oracle pre-signed (price post), user slot empty`, presigned.length === 1 && presigned[0] !== user && tx.signatures[user] === null, presigned.join(","));
  const signed = await signTransaction([lp], tx as never);
  const sig = getSignatureFromTransaction(signed);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; i < 60; i++) {
    const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized" || st?.err) break;
    await sleep(1_000);
  }
  const s = await call<{ state: string; debit: string | null }>("POST", `/trades/${b.json.tradeId}/submitted`, { signature: sig });
  check(`trade ${side} opened via the API`, s.json.state === "LIVE", `${s.json.state} debit ${s.json.debit} tx ${sig}`);
  tradeIds.push(b.json.tradeId);
}

// 4. The "earnings" gap: +8% after the event.
while (Date.now() < event.getTime()) await sleep(2_000);
await driveOracle(SYMBOL, "gap", 8);

// 5. Workers settle everything. Tick until both trades are SETTLED (or 25 min).
const deadline = Date.now() + 25 * MIN;
let settled = false;
while (Date.now() < deadline) {
  await tick(ctx, serverless);
  const views = await Promise.all(tradeIds.map((id) => call<{ state: string }>("GET", `/trades/${id}`)));
  const done = await ctx.db.select().from(protectionMarkets).where(eq(protectionMarkets.momentId, MOMENT_ID));
  console.log(`  ${new Date().toISOString().slice(11, 19)} trades ${views.map((v) => v.json.state).join(",")} markets ${done.map((p) => p.resolution ?? "-").join(",")}`);
  if (views.every((v) => v.json.state === "SETTLED") && done.every((p) => p.resolution)) {
    settled = true;
    break;
  }
  await sleep(15_000);
}
check("both trades SETTLED without user action", settled);

const done = await ctx.db.select().from(protectionMarkets).where(eq(protectionMarkets.momentId, MOMENT_ID));
const up = done.find((p) => p.direction === "GAP_UP");
const down = done.find((p) => p.direction === "GAP_DOWN");
check("GAP_UP resolved YES on a +8% move (threshold 5%)", up?.resolution === "YES", JSON.stringify((up?.evidence as { moveBps?: number })?.moveBps));
check("GAP_DOWN resolved NO", down?.resolution === "NO");
check("evidence has both reference prices", done.every((p) => { const e = p.evidence as { open?: unknown; close?: unknown } | null; return !!e?.open && !!e?.close; }));
const [after] = await ctx.db.select().from(moments).where(eq(moments.id, MOMENT_ID));
check("moment RESOLVED", after?.status === "RESOLVED");

for (const id of tradeIds) {
  const t = await call<{ side: string; maxLoss: string; realizedPnl: string | null }>("GET", `/trades/${id}`);
  const pnl = BigInt(t.json.realizedPnl ?? "0");
  check(`trade ${t.json.side}: loss ≤ max loss`, t.json.realizedPnl !== null && -pnl <= BigInt(t.json.maxLoss), `P&L ${Number(pnl) / 1e6} USDC, max loss ${Number(t.json.maxLoss) / 1e6}`);
}
const inv = JSON.parse((await ctx.redis.get(INVARIANT_KEY)) ?? "{}") as { settled?: number; passed?: number; breaches?: unknown[] };
check("invariant-checker: 100% of settled trades within max loss", !!inv.settled && inv.passed === inv.settled && inv.breaches?.length === 0, `${inv.passed}/${inv.settled}`);
const apiInv = await call<{ ok: boolean }>("GET", "/invariants");
check("API /invariants ok", apiInv.json.ok === true);

// 6. Clean up: price back to the relay, test moment hidden.
await driveOracle(SYMBOL, "clear");
await ctx.db.update(moments).set({ status: "CANCELLED" }).where(eq(moments.id, MOMENT_ID));
await api.close();
await deps.close();
await ctx.close();

const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(failed ? `\nCHECK FAILED (${failed})` : "\nCHECK PASSED");
process.exit(failed ? 1 : 0);
