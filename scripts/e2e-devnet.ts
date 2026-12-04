/**
 * E5, the backend exit gate (PRD §7): 4 short moments, 5 wallets, 20 trades through the API,
 * scripted outcomes, and the real workers settle everything.
 *
 *   NVDA  +8%  gap up      → GAP_UP YES, GAP_DOWN NO
 *   AAPL  −8%  gap down    → GAP_UP NO,  GAP_DOWN YES
 *   AMZN  +0.5% flat        → both NO
 *   TSLA  −12% spike mid-window (liquidates the longs), back to −3% by close → both NO
 *
 * Checks: all 20 trades SETTLED without user action; at least one liquidation during the
 * window; all 8 pm markets resolved per the rule with evidence; every moment RESOLVED;
 * loss ≤ max loss on every trade and invariant 100%; each wallet's USDC change equals the
 * sum of its trades' P&L (no money lost or invented).
 *
 * Test moments are labelled (sources.test) and set CANCELLED at the end. Wallets live in
 * scripts/.e2e-wallets.json (gitignored) and are funded from the admin key.
 *
 *   RESOLVE_BUFFER_S=60 PROTECTION_SEED_USD=60 tsx scripts/e2e-devnet.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  createKeyPairFromBytes,
  getAddressFromPublicKey,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  signTransaction,
} from "@solana/kit";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { buildServer, createDeps } from "@desk/api";
import { and, auditLog, eq, inArray, moments, protectionMarkets } from "@desk/db";
import { createCtx, driveOracle, INVARIANT_KEY, tick } from "@desk/workers";
import { connect, loadRole, sendTx } from "../services/workers/src/lib/chain.js";
import { rpc } from "./lib/kit.js";

const MIN = 60_000;
const USDC = 1_000_000n;
const WALLETS_FILE = new URL("./.e2e-wallets.json", import.meta.url);
const WALLET_USDC = 60n * USDC;
const WALLET_SOL = 0.12;
const MAX_LOSS = [5, 7, 9, 11, 13];

type Script = { symbol: string; label: string; expect: { GAP_UP: "YES" | "NO"; GAP_DOWN: "YES" | "NO" } };
const EVENTS: Script[] = [
  { symbol: "NVDA", label: "gap up +8%", expect: { GAP_UP: "YES", GAP_DOWN: "NO" } },
  { symbol: "AAPL", label: "gap down −8%", expect: { GAP_UP: "NO", GAP_DOWN: "YES" } },
  { symbol: "AMZN", label: "flat +0.5%", expect: { GAP_UP: "NO", GAP_DOWN: "NO" } },
  { symbol: "TSLA", label: "−12% spike, −3% at close", expect: { GAP_UP: "NO", GAP_DOWN: "NO" } },
];
const momentId = (s: string) => `${s}-2098Q4-EARN`;

const results: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
  console.log(results.at(-1));
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usd = (b: bigint) => (Number(b) / 1e6).toFixed(2);

// ─── setup ───────────────────────────────────────────────────────────────────────────────

const ctx = await createCtx();
const deps = await createDeps();
const api = await buildServer(deps);
const call = async <T>(method: "GET" | "POST", url: string, body?: unknown) => {
  const r = await api.inject({ method, url, payload: body as object });
  return { status: r.statusCode, json: r.json() as T };
};
const conn = connect();
const admin = loadRole("admin");
const mint = new PublicKey(ctx.mint);

const wallets: Keypair[] = existsSync(WALLETS_FILE)
  ? (JSON.parse(readFileSync(WALLETS_FILE, "utf8")) as number[][]).map((s) => Keypair.fromSecretKey(Uint8Array.from(s)))
  : Array.from({ length: 5 }, () => Keypair.generate());
writeFileSync(WALLETS_FILE, JSON.stringify(wallets.map((w) => Array.from(w.secretKey))));

async function usdcOf(owner: PublicKey): Promise<bigint> {
  const b = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner)).catch(() => null);
  return b ? BigInt(b.value.amount) : 0n;
}

// Top each wallet up to WALLET_SOL and WALLET_USDC from admin.
for (const [i, w] of wallets.entries()) {
  const ixs = [];
  const sol = await conn.getBalance(w.publicKey);
  if (sol < WALLET_SOL * LAMPORTS_PER_SOL * 0.8) ixs.push(SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: w.publicKey, lamports: Math.round(WALLET_SOL * LAMPORTS_PER_SOL) - sol }));
  const ata = getAssociatedTokenAddressSync(mint, w.publicKey);
  ixs.push(createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, ata, w.publicKey, mint));
  const have = await usdcOf(w.publicKey);
  if (have < WALLET_USDC) ixs.push(createTransferCheckedInstruction(getAssociatedTokenAddressSync(mint, admin.publicKey), mint, ata, admin.publicKey, WALLET_USDC - have, 6));
  await sendTx(conn, ixs, [admin]);
  console.log(`wallet ${i + 1} ${w.publicKey.toBase58()} funded`);
}
const before = await Promise.all(wallets.map((w) => usdcOf(w.publicKey)));

// Prices under our control, at today's level.
const base = new Map<string, bigint>();
for (const e of EVENTS) base.set(e.symbol, await driveOracle(e.symbol, "gap", 0));

// ─── 1. four 15-minute moments ───────────────────────────────────────────────────────────

const t0 = Date.now();
const open = new Date(t0 + 3 * MIN);
const event = new Date(open.getTime() + 4 * MIN);
const close = new Date(open.getTime() + 15 * MIN);
const ids = EVENTS.map((e) => momentId(e.symbol));
for (const e of EVENTS) {
  const id = momentId(e.symbol);
  await ctx.db.delete(protectionMarkets).where(eq(protectionMarkets.momentId, id)).catch(() => {});
  const row = {
    eventTs: event, windowOpenTs: open, windowCloseTs: close, eventDate: event.toISOString().slice(0, 10),
    expectedMoveBps: 500, status: "UPCOMING" as const, dateConfirmed: true, ruleText: "",
  };
  await ctx.db
    .insert(moments)
    .values({
      id, ticker: e.symbol, kind: "EARNINGS", timing: "AMC", priceSource: "sim-override", ...row,
      confirmation: { method: "admin", source: "scripts/e2e-devnet.ts", by: "e2e" }, sources: { test: "e2e-devnet" },
    })
    .onConflictDoUpdate({ target: moments.id, set: row });
}
await tick(ctx);
const pms = await ctx.db.select().from(protectionMarkets).where(inArray(protectionMarkets.momentId, ids));
check("8 protection markets with lookup tables before trading opens", pms.length === 8 && pms.every((p) => p.lookupTable) && Date.now() < open.getTime(), `${pms.length} markets`);

// ─── 2. 20 trades, 5 wallets, through the API ────────────────────────────────────────────

while (Date.now() < open.getTime() + 5_000) await sleep(2_000);
await tick(ctx); // OPEN reference prices

const signers: Awaited<ReturnType<typeof createKeyPairFromBytes>>[] = [];
const users: Awaited<ReturnType<typeof getAddressFromPublicKey>>[] = [];
for (const w of wallets) {
  const kp = await createKeyPairFromBytes(w.secretKey);
  signers.push(kp);
  users.push(await getAddressFromPublicKey(kp.publicKey));
}
interface Placed { id: string; wallet: number; symbol: string; side: "UP" | "DOWN"; maxLoss: number }
const placed: Placed[] = [];
for (const e of EVENTS) {
  for (let w = 0; w < 5; w++) {
    const side = (w + EVENTS.indexOf(e)) % 2 === 0 ? "UP" : "DOWN";
    const maxLossUsd = MAX_LOSS[w]!;
    const q = await call<{ id: string; tradable: boolean; reason: string | null }>("POST", "/quote", { momentId: momentId(e.symbol), side, maxLossUsd });
    if (q.status !== 200 || !q.json.tradable) {
      check(`quote ${e.symbol} ${side} $${maxLossUsd}`, false, `${q.status} ${JSON.stringify(q.json).slice(0, 120)}`);
      continue;
    }
    const b = await call<{ tradeId: string; tx: string; error?: string }>("POST", "/trades/build", { quoteId: q.json.id, user: users[w] });
    if (b.status !== 200) {
      check(`build ${e.symbol} ${side} wallet ${w + 1}`, false, `${b.status} ${b.json.error}`);
      continue;
    }
    const signed = await signTransaction([signers[w]!], getTransactionDecoder().decode(getBase64Encoder().encode(b.json.tx)) as never);
    const sig = getSignatureFromTransaction(signed);
    await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
    for (let i = 0; i < 60; i++) {
      const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
      if (st?.err || st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") break;
      await sleep(1_000);
    }
    const s = await call<{ state: string }>("POST", `/trades/${b.json.tradeId}/submitted`, { signature: sig });
    if (s.json.state !== "LIVE") check(`trade ${e.symbol} ${side} wallet ${w + 1} opened`, false, s.json.state);
    else placed.push({ id: b.json.tradeId, wallet: w, symbol: e.symbol, side, maxLoss: maxLossUsd });
  }
}
check("20 trades opened through the API by 5 wallets", placed.length === 20 && new Set(placed.map((p) => p.wallet)).size === 5, `${placed.length} live`);

// ─── 3. the moves ────────────────────────────────────────────────────────────────────────

while (Date.now() < event.getTime()) await sleep(2_000);
await driveOracle("NVDA", "gap", 8);
await driveOracle("AAPL", "gap", -8);
await driveOracle("AMZN", "gap", 0.5);
await driveOracle("TSLA", "gap", -12);
await tick(ctx); // liquidator sees the TSLA spike
const liqs = await ctx.db.select().from(auditLog).where(eq(auditLog.action, "liquidated"));
const tslaPdas = new Set(
  (await Promise.all(placed.filter((p) => p.symbol === "TSLA").map((p) => call<{ routerTradePda: string }>("GET", `/trades/${p.id}`)))).map((r) => r.json.routerTradePda),
);
const tslaLiqs = liqs.filter((l) => tslaPdas.has(l.entityId));
check("TSLA longs liquidated during the window (before close)", tslaLiqs.length > 0 && Date.now() < close.getTime(), `${tslaLiqs.length} liquidated`);
// Recover to −3% from the original price.
const tslaBase = base.get("TSLA")!;
await driveOracle("TSLA", "set", (Number(tslaBase) / 1e8) * 0.97);

// ─── 4. workers settle everything ────────────────────────────────────────────────────────

const deadline = Date.now() + 30 * MIN;
let settled = false;
while (Date.now() < deadline) {
  await tick(ctx);
  const states = await Promise.all(placed.map((p) => call<{ state: string }>("GET", `/trades/${p.id}`)));
  const ms = await ctx.db.select().from(protectionMarkets).where(inArray(protectionMarkets.momentId, ids));
  const counts = states.reduce<Record<string, number>>((a, s) => ((a[s.json.state] = (a[s.json.state] ?? 0) + 1), a), {});
  console.log(`  ${new Date().toISOString().slice(11, 19)} trades ${JSON.stringify(counts)} markets resolved ${ms.filter((m) => m.resolution).length}/8`);
  if (states.every((s) => s.json.state === "SETTLED") && ms.every((m) => m.resolution)) {
    settled = true;
    break;
  }
  await sleep(15_000);
}
check("all 20 trades SETTLED without user action", settled);

// ─── 5. checks ───────────────────────────────────────────────────────────────────────────

const ms = await ctx.db.select().from(protectionMarkets).where(inArray(protectionMarkets.momentId, ids));
for (const e of EVENTS) {
  for (const dir of ["GAP_UP", "GAP_DOWN"] as const) {
    const m = ms.find((x) => x.momentId === momentId(e.symbol) && x.direction === dir);
    const ev = m?.evidence as { open?: { priceE8: string }; close?: { priceE8: string }; moveBps?: number } | null;
    check(
      `${e.symbol} ${e.label}: ${dir} ${e.expect[dir]} with evidence`,
      m?.resolution === e.expect[dir] && !!ev?.open && !!ev?.close && !!m?.resolutionTx,
      `${m?.resolution ?? "unresolved"}, move ${ev?.moveBps ?? "?"} bps`,
    );
  }
}
const resolved = await ctx.db.select().from(moments).where(and(inArray(moments.id, ids), eq(moments.status, "RESOLVED")));
check("4 moments RESOLVED", resolved.length === 4);

const pnlByWallet = Array<bigint>(5).fill(0n);
let worst = "";
let allWithin = true;
for (const p of placed) {
  const t = await call<{ realizedPnl: string | null; maxLoss: string }>("GET", `/trades/${p.id}`);
  const pnl = BigInt(t.json.realizedPnl ?? "0");
  pnlByWallet[p.wallet]! += pnl;
  if (t.json.realizedPnl === null || -pnl > BigInt(t.json.maxLoss)) {
    allWithin = false;
    worst += ` ${p.symbol}/${p.side}/w${p.wallet + 1}: ${usd(pnl)}`;
  }
  console.log(`  ${p.symbol.padEnd(5)} ${p.side.padEnd(4)} w${p.wallet + 1} max loss $${p.maxLoss}  P&L ${usd(pnl)}`);
}
check("every trade lost at most its max loss", allWithin, worst);
const inv = JSON.parse((await ctx.redis.get(INVARIANT_KEY)) ?? "{}") as { settled?: number; passed?: number; breaches?: unknown[] };
check("invariant-checker: 100% of settled trades within max loss", !!inv.settled && inv.passed === inv.settled && inv.breaches?.length === 0, `${inv.passed}/${inv.settled}`);

const after = await Promise.all(wallets.map((w) => usdcOf(w.publicKey)));
const mismatch = wallets.map((_, i) => after[i]! - before[i]! - pnlByWallet[i]!).filter((d) => d !== 0n);
check("each wallet's USDC change = sum of its trades' P&L", mismatch.length === 0, wallets.map((_, i) => `w${i + 1} ${usd(after[i]! - before[i]!)}`).join(", "));

// ─── cleanup ─────────────────────────────────────────────────────────────────────────────

for (const e of EVENTS) await driveOracle(e.symbol, "clear");
await ctx.db.update(moments).set({ status: "CANCELLED" }).where(inArray(moments.id, ids));
await api.close();
await deps.close();
await ctx.close();

const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(failed ? `\nE2E FAILED (${failed})` : "\nE2E PASSED");
process.exit(failed ? 1 : 0);
