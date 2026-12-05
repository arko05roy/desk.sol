/**
 * V5 (re-scoped for V8) exit gate on devnet: "liquidation refunds you", with no user action
 * after the open. Needs an API with a short refund window (REFUND_WINDOW_S) and the workers
 * (price relay + runner) running.
 *
 *   tsx src/hours/refund-e2e.ts        API=http://localhost:8788 SYMBOL=AMD
 *
 * Two refunded trades in one fresh window: UP (gets liquidated) and DOWN (held to the window's
 * close). The crash is a real oracle price post below the UP trade's liquidation price, in the
 * same transaction as the permissionless liquidation, so the resolver sees the touch in
 * `price_posts` exactly as it would see a real crash. Then nothing but the workers: keeper
 * closes DOWN at window close, the touch markets resolve, the refund is claimed to the user.
 * Checks: UP refunded (payout ≥ its refund), DOWN not; I2 green; the wallet's USDC change
 * equals the two positions' P&L to the base unit.
 */
import {
  AccountRole,
  address,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  signTransaction,
} from "@solana/kit";
import { associatedTokenAddress, deskApi, momentAccounts, router, sim } from "@desk/sdk";
import type { PositionView, RefundedQuote } from "@desk/shared";
import { roleSigner, rpc, send } from "../lib/kit.js";

const BASE = process.env.API ?? "http://localhost:8788";
const SYMBOL = process.env.SYMBOL ?? "AMD";
const MINT = address(process.env.MUSDC_MINT ?? "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const ROUTER = address(process.env.DESK_ROUTER_PROGRAM_ID ?? "CaTBesYqZ4siccy7bPcTPBvpJLQVv16Gf91uhVjhqfRE");
const SIM = address(process.env.DESK_PERP_SIM_PROGRAM_ID ?? "FpDtebYJHyH9o2XvXn93zmCakbCkHRKaNmCbajB19vba");
const api = deskApi(BASE);
const j = (d: unknown) => (typeof d === "string" ? d : JSON.stringify(d, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
const results: { check: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean, detail: unknown) => {
  results.push({ check: name, ok });
  console.log(new Date().toISOString().slice(11, 19), ok ? "PASS" : "FAIL", name, j(detail));
};
const log = (msg: string, d?: unknown) => console.log(new Date().toISOString().slice(11, 19), "....", msg, d === undefined ? "" : j(d));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const wallet = await roleSigner("lp");
const keeper = await roleSigner("keeper");
const oracle = await roleSigner("oracle");
const user = wallet.address as string;

async function usdc(owner: string): Promise<bigint> {
  const r = await rpc().getTokenAccountsByOwner(address(owner), { mint: MINT }, { encoding: "jsonParsed" }).send();
  return r.value.reduce((s, a) => s + BigInt((a.account.data as { parsed: { info: { tokenAmount: { amount: string } } } }).parsed.info.tokenAmount.amount), 0n);
}

async function signAndSend(b64: string): Promise<string> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(b64));
  const signed = await signTransaction([wallet.keyPair], tx);
  const sig = getSignatureFromTransaction(signed);
  await rpc().sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; i < 90; i++) {
    const st = (await rpc().getSignatureStatuses([sig]).send()).value[0];
    if (st?.err) throw new Error(`tx ${sig} failed: ${j(st.err)}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
    await sleep(500);
  }
  throw new Error(`tx ${sig} not confirmed`);
}

async function openRefunded(hourId: string, side: "UP" | "DOWN"): Promise<{ q: RefundedQuote; p: PositionView }> {
  await api.prepareRefunded({ hourId, side });
  const q = await api.refundedQuote({ hourId, side, amountUsd: 20 });
  if (!("leverage" in q) || !q.tradable) throw new Error(`${side} quote not tradable: ${j(q)}`);
  const b = await api.buildRefunded({ quoteId: q.id, user });
  const sig = await signAndSend(b.tx);
  const p = await api.positionSubmitted(b.positionId, sig);
  return { q, p };
}

try {
  const before = await usdc(user);
  log("wallet", { user, usdc: Number(before) / 1e6 });

  // 1. A fresh, short window
  const w = await api.refundWindow(SYMBOL);
  const endMs = Date.parse(w.endTs);
  check("short refund window", endMs - Date.now() < 40 * 60_000 && endMs - Date.now() > 11 * 60_000, w);

  // 2. Two refunded trades
  const up = await openRefunded(w.hourId, "UP");
  check("UP refunded trade LIVE", up.p.state === "LIVE", { lev: up.q.leverage, liq: up.q.liqPrice, level: up.q.level, refund: up.q.refund, cost: up.q.refundCost });
  const down = await openRefunded(w.hourId, "DOWN");
  check("DOWN refunded trade LIVE", down.p.state === "LIVE", { lev: down.q.leverage, liq: down.q.liqPrice, level: down.q.level, refund: down.q.refund });

  // 3. Crash: oracle post below UP's liquidation price + liquidation, one transaction
  const t = (await router.fetchEventTrade(rpc(), address(up.p.pda!))).data;
  const mkt = (await sim.fetchSimMarket(rpc(), t.simMarket)).data;
  const liqE8 = BigInt(Math.floor(up.p.liqPrice! * 1e8));
  const crashE8 = (liqE8 * 990n) / 1000n;
  const [simConfig] = await sim.findConfigPda({ programAddress: SIM });
  const post = sim.getPostPricesInstruction(
    { oracleAuthority: oracle, config: simConfig, prices: [{ priceE8: crashE8, publishTs: BigInt(Math.floor(Date.now() / 1000) + 1), sourceSlot: mkt.relaySourceSlot }] },
    { programAddress: SIM },
  );
  const postIx = { ...post, accounts: [...post.accounts, { address: t.simMarket, role: AccountRole.WRITABLE }] };
  const m = await momentAccounts({ programs: { router: ROUTER, sim: SIM }, mint: MINT, symbol: SYMBOL, pmMarket: t.pmMarket, marketCreator: address(process.env.MARKET_CREATOR ?? "AVAe1qj94pNjfVKruJi8CK4SrDHDai8vwKPaNiK6iNF7") });
  const userUsdc = await associatedTokenAddress(t.user, MINT);
  const liq = await router.getLiquidateEventTradeInstructionAsync(
    { caller: keeper, trade: address(up.p.pda!), user: t.user, userUsdc, mint: MINT, simProgram: SIM, simConfig: m.simConfig, simMarket: t.simMarket, simPosition: t.perpPosition, simVault: m.simVault },
    { programAddress: ROUTER },
  );
  const crashSig = await send([postIx, liq], keeper);
  const after = (await router.fetchEventTrade(rpc(), address(up.p.pda!))).data;
  check("crash post + liquidation land together", after.state !== router.TradeState.Open, { crash: Number(crashE8) / 1e8, liq: up.p.liqPrice, level: up.q.level, state: router.TradeState[after.state], tx: crashSig });

  // 4. Hands off: wait for the workers to settle both
  const deadline = endMs + 20 * 60_000;
  let a = up.p, b = down.p;
  log("waiting for settlement (no user action)", { windowEnd: w.endTs, deadline: new Date(deadline).toISOString() });
  while (Date.now() < deadline && !(a.state === "SETTLED" && b.state === "SETTLED")) {
    await sleep(30_000);
    [a, b] = await Promise.all([api.position(up.p.id), api.position(down.p.id)]);
    log("states", { up: [a.state, a.refunded, a.payout], down: [b.state, b.refunded, b.payout] });
  }
  check("UP settled with the refund", a.state === "SETTLED" && a.refunded === true && BigInt(a.payout ?? 0) >= BigInt(up.q.refund), { payout: a.payout, refund: up.q.refund, pnl: a.pnl });
  check("DOWN settled, no refund", b.state === "SETTLED" && b.refunded === false, { payout: b.payout, pnl: b.pnl });

  // 5. Invariants + wallet reconciliation
  const inv = (await (await fetch(`${BASE}/invariants`)).json()) as { ok: boolean; breaches: unknown[]; hours?: { i2?: unknown } };
  check("invariants green (I2 incl.)", inv.ok, { breaches: inv.breaches, i2: inv.hours?.i2 });
  const delta = (await usdc(user)) - before;
  const pnl = BigInt(a.pnl ?? 0) + BigInt(b.pnl ?? 0);
  check("wallet USDC change = P&L to the base unit", delta === pnl, { delta: delta.toString(), pnl: pnl.toString() });
} catch (e) {
  check("run", false, (e as Error).message.slice(0, 600));
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
