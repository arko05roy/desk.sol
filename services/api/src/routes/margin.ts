/**
 * Trade from Earn (desk_vault `margin.rs`): pledge Earn shares, the vault lends the margin for
 * one isolated sim position, long or short. Same math as the program: loan = margin + open
 * fee ≤ 85% of the pledged shares' value at NAV. A loss is paid in pledged shares; profit goes
 * to the wallet; the rest of the shares go back to Earn.
 */
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { address, createNoopSigner, getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { associatedTokenAddress, sim, vault, vaultNav, vaultShortValue, vaultValueOf } from "@desk/sdk";
import {
  MARGIN_LTV_BPS,
  MarginBuildRequest,
  MarginCloseRequest,
  VAULT_DEFAULTS,
  type MarginBuildResponse,
  type MarginList,
  type MarginTradeView,
} from "@desk/shared";
import type { Deps } from "../deps.js";
import { countryOf } from "./trades.js";
import { userTx } from "./hours.js";
import type { EarnReads, Live } from "./earn.js";

const programAddress = address(process.env.DESK_VAULT_PROGRAM_ID || VAULT_DEFAULTS.programId);
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM = address("11111111111111111111111111111111");
const BPS = 10_000n;
const E8 = 1e8;
/** Pledge this much above the minimum so a small price move before landing doesn't fail it. */
const PLEDGE_CUSHION_BPS = 200n;

const enc = new TextEncoder();
const u64le = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

function pdas(simProgram: Address) {
  const ae = getAddressEncoder();
  return {
    trade: async (v: Address, owner: Address, nonce: bigint) =>
      (await getProgramDerivedAddress({ programAddress, seeds: [enc.encode("mt"), ae.encode(v), ae.encode(owner), u64le(nonce)] }))[0],
    position: async (owner: Address) =>
      (await getProgramDerivedAddress({ programAddress: simProgram, seeds: [enc.encode("position"), ae.encode(owner), u64le(0n)] }))[0],
    depositor: async (v: Address, owner: Address) =>
      (await getProgramDerivedAddress({ programAddress, seeds: [enc.encode("dep"), ae.encode(v), ae.encode(owner)] }))[0],
  };
}

/** Sim liquidation price (sim `math::liq_price`), display units. */
function liqPrice(side: "UP" | "DOWN", margin: bigint, notional: bigint, mmBps: number, entryE8: bigint): number | null {
  if (notional === 0n) return null;
  const maint = (notional * BigInt(mmBps)) / BPS;
  const delta = (entryE8 * (margin - maint)) / notional;
  const p = side === "UP" ? entryE8 - delta : entryE8 + delta;
  return p > 0n ? Number(p) / E8 : 0;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export async function marginRoutes(app: FastifyInstance, deps: Deps, r: EarnReads) {
  const simProgram = deps.config.simProgram;
  const P = pdas(simProgram);
  const [simConfig] = await sim.findConfigPda({ programAddress: simProgram });
  const [simVault] = await sim.findVaultPda({ programAddress: simProgram });

  async function navOf(l: Live, symbol: string) {
    const mark = deps.prices.get(symbol)?.priceE8 ?? 0n;
    const market = (await deps.chain.simMarkets()).find((m) => m.symbol === symbol);
    const shortVal = l.short && mark > 0n ? vaultShortValue(l.short, market?.takerFeeBps ?? 0, mark) : 0n;
    return { mark, market, nav: vaultNav(l.tokens, l.buffer + l.v.seededOut, shortVal, mark) };
  }

  const vaultAccounts = (l: Live) => ({
    vault: l.v.address,
    simMarket: l.v.simMarket,
    shortPosition: l.short ? l.v.shortPosition : undefined,
    tokens: l.v.tokens,
    buffer: l.v.buffer,
    usdcMint: deps.config.mint,
  });

  app.post("/earn/margin/build", async (req, reply) => {
    const body = MarginBuildRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const q = body.data;
    if (!q.preview) {
      const country = countryOf(req);
      if ((country && deps.config.blockedCountries.has(country)) || (!country && process.env.GEOFENCE_STRICT === "1")) {
        return reply.code(451).send({ error: "desk.sol isn't available where you are." });
      }
    }
    const l = (await r.vaults()).get(q.symbol);
    if (!l) return reply.code(404).send({ error: "no such vault" });
    await deps.prices.ensureFresh().catch(() => {});
    const fresh = deps.prices.get(q.symbol)?.fresh ?? false;
    const { mark, market, nav } = await navOf(l, q.symbol);
    const owner = address(q.user);
    const d = await vault.fetchMaybeDepositor(deps.chain.rpc, await P.depositor(l.v.address, owner));
    const myShares = d.exists ? d.data.shares : 0n;
    const ticker = `${q.symbol}x`;

    const levBps = BigInt(Math.round(q.leverage * 10_000));
    const feeBps = BigInt(market?.takerFeeBps ?? 0);
    const margin = BigInt(q.margin);
    const notional = (margin * levBps) / BPS;
    const fee = ceilDiv(notional * feeBps, BPS);
    const loan = margin + fee;
    const earnValue = vaultValueOf(myShares, nav, l.v.totalShares);
    // Most margin the whole Earn position backs: (m + m·lev·fee) ≤ value·LTV, and the buffer.
    const lendable = (earnValue * BigInt(MARGIN_LTV_BPS)) / BPS;
    const perMargin = BPS * BPS + levBps * feeBps;
    let maxMargin = (lendable * BPS * BPS) / perMargin;
    const bufMax = (l.buffer * BPS * BPS) / perMargin;
    if (bufMax < maxMargin) maxMargin = bufMax;
    // Shares worth loan / LTV (+ cushion), never more than they hold.
    const needValue = ceilDiv(loan * BPS * (BPS + PLEDGE_CUSHION_BPS), BigInt(MARGIN_LTV_BPS) * BPS);
    let pledge = nav > 0n ? ceilDiv(needValue * l.v.totalShares, nav) : 0n;
    if (pledge > myShares) pledge = myShares;
    const pledgeValue = vaultValueOf(pledge, nav, l.v.totalShares);

    let reason: string | null = null;
    if (!fresh || mark <= 0n || !market) reason = "Prices are paused. Try again shortly.";
    else if (myShares === 0n) reason = `Put ${ticker} to Earn first. Your Earn balance is your margin.`;
    else if (margin <= 0n) reason = "Enter a margin amount.";
    else if (levBps > BigInt(market.maxLeverageBps)) reason = `Up to ${market.maxLeverageBps / 10_000}x on ${q.symbol}.`;
    else if (loan > l.buffer) reason = "The vault can't lend that much right now. Try a smaller amount.";
    else if (loan * BPS > pledgeValue * BigInt(MARGIN_LTV_BPS)) reason = `Your Earn balance backs up to ${(Number(maxMargin) / 1e6).toFixed(2)} USDC of margin at ${q.leverage}x.`;

    const res: MarginBuildResponse = {
      symbol: q.symbol,
      side: q.side,
      margin: margin.toString(),
      notional: notional.toString(),
      fee: fee.toString(),
      loan: loan.toString(),
      pledgeShares: pledge.toString(),
      pledgeValue: pledgeValue.toString(),
      earnValue: earnValue.toString(),
      maxMargin: (maxMargin > 0n ? maxMargin : 0n).toString(),
      entry: mark > 0n ? Number(mark) / E8 : null,
      liqPrice: market && mark > 0n ? liqPrice(q.side, margin, notional, market.mmBps, mark) : null,
      maxLoss: loan.toString(),
      tradable: reason === null,
      reason,
      tx: null,
    };
    if (q.preview || !res.tradable) return res;

    const user = createNoopSigner(owner);
    const nonce = randomBytes(8).readBigUInt64LE() >> 1n;
    const trade = await P.trade(l.v.address, owner, nonce);
    const ix = await vault.getMarginOpenInstructionAsync(
      {
        user,
        ...vaultAccounts(l),
        depositor: await P.depositor(l.v.address, owner),
        marginTrade: trade,
        tradeUsdc: await associatedTokenAddress(trade, deps.config.mint),
        simConfig,
        simPosition: await P.position(trade),
        simVault,
        simProgram,
        tokenProgram: TOKEN,
        associatedTokenProgram: ATA_PROGRAM,
        systemProgram: SYSTEM,
        nonce,
        side: q.side === "UP" ? sim.Side.Up : sim.Side.Down,
        margin,
        leverageBps: Number(levBps),
        pledgeShares: pledge,
      },
      { programAddress },
    );
    res.tx = await userTx(deps, q.symbol, user, [ix], null);
    return res;
  });

  // Open trades from Earn for one wallet (MarginTrade.owner sits at offset 8 + 32).
  app.get("/earn/margin", async (req, reply) => {
    const user = (req.query as { user?: string }).user;
    if (!user) return reply.code(400).send({ error: "user is required" });
    const accs = await deps.chain.rpc
      .getProgramAccounts(programAddress, {
        encoding: "base64",
        filters: [
          { memcmp: { offset: 0n, bytes: Buffer.from(vault.MARGIN_TRADE_DISCRIMINATOR).toString("base64") as never, encoding: "base64" } },
          { memcmp: { offset: 40n, bytes: address(user) as never, encoding: "base58" } },
        ],
      })
      .send();
    const dec = vault.getMarginTradeDecoder();
    const byAddr = new Map([...(await r.vaults()).values()].map((l) => [l.v.address as string, l]));
    const trades: MarginTradeView[] = [];
    for (const a of accs) {
      const t = dec.decode(Buffer.from(a.account.data[0], "base64"));
      const l = byAddr.get(t.vault);
      if (!l) continue;
      const sym = l.v.symbol;
      const { mark, market, nav } = await navOf(l, sym);
      const pos = await deps.chain.simPosition(t.position).catch(() => null);
      const side = t.side === sim.Side.Up ? "UP" : "DOWN";
      const notional = pos ? BigInt(pos.notional.toString()) : (t.margin * BigInt(t.leverageBps)) / BPS;
      const entryE8 = pos ? BigInt(pos.entryPriceE8.toString()) : t.entryE8;
      const closeFee = ceilDiv(notional * BigInt(market?.takerFeeBps ?? 0), BPS);
      const move = mark > 0n ? (notional * (mark - entryE8)) / entryE8 : 0n;
      const pnl = (side === "UP" ? move : -move) - closeFee;
      trades.push({
        address: a.pubkey,
        symbol: sym,
        ticker: `${sym}x`,
        side,
        margin: t.margin.toString(),
        leverage: t.leverageBps / 10_000,
        notional: notional.toString(),
        loan: t.loan.toString(),
        pledgeShares: t.pledgedShares.toString(),
        pledgeValue: vaultValueOf(t.pledgedShares, nav, l.v.totalShares).toString(),
        entry: Number(entryE8) / E8,
        mark: mark > 0n ? Number(mark) / E8 : null,
        liqPrice: market ? liqPrice(side, t.margin, notional, market.mmBps, entryE8) : null,
        pnl: (pos ? (pnl < -t.margin ? -t.margin : pnl) : -t.margin).toString(),
        live: pos !== null,
        openedAt: new Date(Number(t.openedAt) * 1000).toISOString(),
      });
    }
    trades.sort((a, b) => b.openedAt.localeCompare(a.openedAt));
    const list: MarginList = { trades };
    return list;
  });

  // Close (live position, owner signs) or settle (the sim already closed it).
  app.post("/earn/margin/close", async (req, reply) => {
    const body = MarginCloseRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request" });
    const owner = address(body.data.user);
    const tradeAddr = address(body.data.trade);
    const t = await vault.fetchMaybeMarginTrade(deps.chain.rpc, tradeAddr);
    if (!t.exists || t.data.owner !== owner) return reply.code(404).send({ error: "no such trade" });
    const l = [...(await r.vaults()).values()].find((x) => x.v.address === t.data.vault);
    if (!l) return reply.code(404).send({ error: "no such vault" });
    const live = (await deps.chain.simPosition(t.data.position).catch(() => null)) !== null;
    const user = createNoopSigner(owner);
    const accounts = {
      caller: user,
      ...vaultAccounts(l),
      depositor: await P.depositor(l.v.address, owner),
      marginTrade: tradeAddr,
      tradeUsdc: await associatedTokenAddress(tradeAddr, deps.config.mint),
      owner,
      ownerUsdc: await associatedTokenAddress(owner, deps.config.mint),
      simConfig,
      simPosition: t.data.position,
      simVault,
      simProgram,
      tokenProgram: TOKEN,
    };
    const ix = live
      ? await vault.getMarginCloseInstructionAsync(accounts, { programAddress })
      : await vault.getMarginSettleInstructionAsync(accounts, { programAddress });
    return { tx: await userTx(deps, l.v.symbol, user, [ix], null), settle: !live };
  });
}
