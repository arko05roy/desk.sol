/**
 * Earn, S2 (PRD-stocks §2.2, §5): the holder vaults. Read from chain; previews use the
 * same math as the program (`@desk/sdk` vault helpers). Deposits and withdrawals are one
 * user signature each, led by the oracle's price post.
 */
import type { FastifyInstance } from "fastify";
import { address, createNoopSigner, type Address } from "@solana/kit";
import {
  associatedTokenAddress,
  sim,
  token2022Ata,
  TOKEN_2022_PROGRAM_ADDRESS,
  vault,
  vaultNav,
  vaultSharesFor,
  vaultShortValue,
  vaultSplit,
  vaultTokenValue,
  vaultValueOf,
  vaultHedgeDriftBps,
} from "@desk/sdk";
import { EarnBuildRequest, S5_APY, VAULT_DEFAULTS, type EarnBuildResponse, type EarnList, type EarnVault } from "@desk/shared";
import type { Deps } from "../deps.js";
import { countryOf } from "./trades.js";
import { userTx } from "./hours.js";

const programAddress = address(process.env.DESK_VAULT_PROGRAM_ID || VAULT_DEFAULTS.programId);
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const E8 = 1e8;
const YEAR_S = 365 * 86_400;
/** APY so far is shown once a vault has this much history. */
const MIN_AGE_FOR_APY_S = 3_600;
const symStr = (b: ArrayLike<number>) => new TextDecoder().decode(Uint8Array.from(b)).replace(/\0+$/, "");

function cached<T>(ttlMs: number, load: () => Promise<T>) {
  let hit: { at: number; v: Promise<T> } | null = null;
  return () => {
    if (hit && Date.now() - hit.at < ttlMs) return hit.v;
    const v = load().catch((e) => {
      hit = null;
      throw e;
    });
    hit = { at: Date.now(), v };
    return v;
  };
}

interface Live {
  v: Omit<vault.Vault, "symbol"> & { address: Address; symbol: string };
  tokens: bigint;
  buffer: bigint;
  short: sim.SimPosition | null;
}

function reads(deps: Deps) {
  const config = cached(30_000, async () => (await vault.fetchConfig(deps.chain.rpc, (await vault.findConfigPda({ programAddress }))[0])).data);
  const vaults = cached(5_000, async (): Promise<Map<string, Live>> => {
    const accs = await deps.chain.rpc
      .getProgramAccounts(programAddress, {
        encoding: "base64",
        filters: [{ memcmp: { offset: 0n, bytes: Buffer.from(vault.VAULT_DISCRIMINATOR).toString("base64") as never, encoding: "base64" } }],
      })
      .send();
    const dec = vault.getVaultDecoder();
    const rows = accs.map((a) => {
      const d = dec.decode(Buffer.from(a.account.data[0], "base64"));
      return { ...d, address: a.pubkey, symbol: symStr(d.symbol) };
    });
    // Balances of every vault's two accounts in one call (≤ 100 per call).
    const keys = rows.flatMap((r) => [r.tokens, r.buffer]);
    const bal = new Map<string, bigint>();
    for (let i = 0; i < keys.length; i += 100) {
      const got = await deps.chain.rpc.getMultipleAccounts(keys.slice(i, i + 100), { encoding: "base64" }).send();
      got.value.forEach((acc, j) => {
        if (!acc) return;
        const data = Buffer.from(acc.data[0], "base64");
        bal.set(keys[i + j]!, data.length >= 72 ? data.readBigUInt64LE(64) : 0n);
      });
    }
    const shorts = rows.filter((r) => r.hasShort);
    const shortAcc = shorts.length ? await sim.fetchAllMaybeSimPosition(deps.chain.rpc, shorts.map((r) => r.shortPosition)) : [];
    const byPos = new Map(shortAcc.map((s) => [s.address, s.exists ? s.data : null]));
    return new Map(
      rows.map((r) => [r.symbol, { v: r, tokens: bal.get(r.tokens) ?? 0n, buffer: bal.get(r.buffer) ?? 0n, short: r.hasShort ? (byPos.get(r.shortPosition) ?? null) : null }]),
    );
  });
  // Funding now = Phoenix's realized hourly funding over the last 24 h, annualised.
  const funding = cached(600_000, async () => {
    const syms = [...(await vaults()).keys()];
    const to = Date.now();
    const out = new Map<string, number | null>();
    for (let i = 0; i < syms.length; i += 4) {
      await Promise.all(
        syms.slice(i, i + 4).map(async (sym) => {
          try {
            const url = `https://perp-api.phoenix.trade/v1/funding/${sym}/rates?startTime=${to - 86_400_000}&endTime=${to}&limit=100`;
            let r = await fetch(url);
            for (let t = 1; t <= 3 && r.status === 429; t++) {
              await new Promise((ok) => setTimeout(ok, 700 * t));
              r = await fetch(url);
            }
            const rates = r.ok ? (((await r.json()) as { rates?: { fundingRatePercentage: string }[] }).rates ?? []) : [];
            out.set(sym, rates.length ? (rates.reduce((a, x) => a + Number(x.fundingRatePercentage) / 100, 0) / rates.length) * 8_760 : null);
          } catch (e) {
            console.warn("funding history", sym, (e as Error).message);
          }
        }),
      );
    }
    return out;
  });
  return { vaults, funding, config };
}

async function feeBps(deps: Deps, symbol: string): Promise<number> {
  return (await deps.chain.simMarkets()).find((m) => m.symbol === symbol)?.takerFeeBps ?? 0;
}

async function view(deps: Deps, l: Live, fundingApr: number | null, user: string | null): Promise<EarnVault> {
  const p = deps.prices.get(l.v.symbol);
  const mark = p?.priceE8 ?? 0n;
  const shortVal = l.short && mark > 0n ? vaultShortValue(l.short, await feeBps(deps, l.v.symbol), mark) : 0n;
  const nav = vaultNav(l.tokens, l.buffer + l.v.seededOut, shortVal, mark);
  const tokensUsd = vaultTokenValue(l.tokens, mark);
  const notional = l.short?.notional ?? 0n;
  const drift = Number(vaultHedgeDriftBps(l.tokens, l.short));
  const net = l.v.fundingTotal + BigInt(l.v.refundFeesTotal) - BigInt(l.v.refundsPaidTotal) - BigInt(l.v.feesTotal);
  const ageS = Math.floor(deps.now().getTime() / 1000) - Number(l.v.createdAt);
  // Deposits now are the base; until a better average exists this is honest about being rough.
  const apy = ageS >= MIN_AGE_FOR_APY_S && tokensUsd > 0n ? (Number(net) / Number(tokensUsd)) * (YEAR_S / ageS) : null;
  let you: EarnVault["you"] = null;
  if (user) {
    const [dep] = await vault.findDepositorPda({ vault: l.v.address, user: address(user) }, { programAddress });
    const d = await vault.fetchMaybeDepositor(deps.chain.rpc, dep);
    if (d.exists && d.data.shares > 0n) {
      const value = vaultValueOf(d.data.shares, nav, l.v.totalShares);
      you = {
        shares: d.data.shares.toString(),
        value: value.toString(),
        cost: d.data.costUsd.toString(),
        earned: (value - d.data.costUsd).toString(),
        tokenClaim: d.data.tokenClaim.toString(),
      };
    }
  }
  return {
    symbol: l.v.symbol,
    ticker: `${l.v.symbol}x`,
    price: p ? Number(p.priceE8) / E8 : null,
    tokens: l.tokens.toString(),
    tokensUsd: tokensUsd.toString(),
    buffer: l.buffer.toString(),
    shortNotional: notional.toString(),
    shortEntry: l.short ? Number(l.short.entryPriceE8) / E8 : null,
    hedgeDriftBps: drift,
    nav: nav.toString(),
    totalShares: l.v.totalShares.toString(),
    fundingTotal: l.v.fundingTotal.toString(),
    feesTotal: l.v.feesTotal.toString(),
    refundFeesTotal: l.v.refundFeesTotal.toString(),
    refundsPaidTotal: l.v.refundsPaidTotal.toString(),
    net: net.toString(),
    apySoFar: apy,
    fundingNowApr: fundingApr,
    seededOut: l.v.seededOut.toString(),
    backtestApy: S5_APY[l.v.symbol] ?? null,
    createdAt: new Date(Number(l.v.createdAt) * 1000).toISOString(),
    you,
  };
}

export async function earnRoutes(app: FastifyInstance, deps: Deps) {
  const r = reads(deps);

  app.get("/earn", async (req) => {
    const user = (req.query as { user?: string }).user ?? null;
    await deps.prices.ensureFresh().catch(() => {});
    const [vs, apr] = await Promise.all([r.vaults(), r.funding().catch((e) => (console.warn("funding now", (e as Error).message), new Map<string, number | null>()))]);
    const out = await Promise.all([...vs.values()].map((l) => view(deps, l, apr.get(l.v.symbol) ?? null, user)));
    out.sort((a, b) => Number(BigInt(b.tokensUsd) - BigInt(a.tokensUsd)) || a.symbol.localeCompare(b.symbol));
    const sum = (f: (v: EarnVault) => string) => out.reduce((s, v) => s + BigInt(f(v)), 0n).toString();
    const list: EarnList = {
      vaults: out,
      totals: { depositsUsd: sum((v) => v.tokensUsd), fundingTotal: sum((v) => v.fundingTotal), refundFeesTotal: sum((v) => v.refundFeesTotal), refundsPaidTotal: sum((v) => v.refundsPaidTotal), net: sum((v) => v.net) },
    };
    return list;
  });

  app.post("/earn/build", async (req, reply) => {
    const body = EarnBuildRequest.safeParse(req.body);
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
    const p = deps.prices.get(q.symbol);
    const mark = p?.priceE8 ?? 0n;
    const cfg = await r.config();
    const shortVal = l.short && mark > 0n ? vaultShortValue(l.short, await feeBps(deps, q.symbol), mark) : 0n;
    const nav = vaultNav(l.tokens, l.buffer + l.v.seededOut, shortVal, mark);
    const owner = address(q.user);
    const [dep] = await vault.findDepositorPda({ vault: l.v.address, user: owner }, { programAddress });
    const d = await vault.fetchMaybeDepositor(deps.chain.rpc, dep);
    const ticker = `${q.symbol}x`;

    let reason: string | null = null;
    let tokens = 0n;
    let usdc = 0n;
    let value = 0n;
    let shares = 0n;
    if (!p?.fresh || mark <= 0n) reason = "Prices are paused. Try again shortly.";
    if (q.action === "DEPOSIT") {
      tokens = BigInt(q.tokens!);
      value = vaultTokenValue(tokens, mark);
      shares = vaultSharesFor(value, nav, l.v.totalShares);
      const held = await tokenBalance(deps, await token2022Ata(owner, l.v.mint));
      if (!reason && cfg.paused) reason = "Earn is paused for new deposits. Withdrawals still work.";
      else if (!reason && tokens <= 0n) reason = "Enter how much to put to Earn.";
      else if (!reason && held < tokens) reason = `You hold ${(Number(held) / 1e6).toFixed(6)} ${ticker}.`;
      else if (!reason && vaultTokenValue(l.tokens + tokens, mark) > cfg.maxTokensUsd) reason = `The ${ticker} vault is full for now (devnet cap).`;
    } else {
      if (!d.exists || d.data.shares === 0n) return reply.code(409).send({ error: `You have no ${ticker} earning.` });
      const mine = d.data.shares;
      shares = q.pct === 100 ? mine : (mine * BigInt(q.pct!)) / 100n;
      value = vaultValueOf(shares, nav, l.v.totalShares);
      const claim = (d.data.tokenClaim * shares) / mine;
      [tokens, usdc] = vaultSplit(value, claim, l.tokens, l.buffer, mark);
      if (!reason && usdc > l.buffer) reason = "The vault is rebalancing. Try again in a minute.";
    }
    const res: EarnBuildResponse = {
      action: q.action,
      tokens: tokens.toString(),
      usdc: usdc.toString(),
      value: value.toString(),
      shares: shares.toString(),
      tradable: reason === null && shares > 0n,
      reason: reason ?? (shares > 0n ? null : "That's too small."),
      tx: null,
    };
    if (q.preview || !res.tradable) return res;

    const user = createNoopSigner(owner);
    const slip = BigInt(VAULT_DEFAULTS.slippageBps);
    const accounts = {
      user,
      vault: l.v.address,
      simMarket: l.v.simMarket,
      shortPosition: l.short ? l.v.shortPosition : undefined,
      mint: l.v.mint,
      tokens: l.v.tokens,
      buffer: l.v.buffer,
      usdcMint: deps.config.mint,
      userToken: await token2022Ata(owner, l.v.mint),
      userUsdc: await associatedTokenAddress(owner, deps.config.mint),
      token2022Program: TOKEN_2022_PROGRAM_ADDRESS,
      usdcTokenProgram: TOKEN,
    };
    const ix =
      q.action === "DEPOSIT"
        ? await vault.getDepositInstructionAsync({ ...accounts, amount: tokens, minShares: (shares * (10_000n - slip)) / 10_000n }, { programAddress })
        : await vault.getWithdrawInstructionAsync({ ...accounts, shares, minValue: (value * (10_000n - slip)) / 10_000n }, { programAddress });
    res.tx = await userTx(deps, q.symbol, user, [ix], null);
    return res;
  });
}

async function tokenBalance(deps: Deps, a: Address): Promise<bigint> {
  const r = await deps.chain.rpc.getTokenAccountBalance(a).send().catch(() => null);
  return r ? BigInt(r.value.amount) : 0n;
}
