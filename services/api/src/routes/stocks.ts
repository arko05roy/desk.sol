/**
 * Stocks flow, S1 (PRD-stocks §2.1, §5): devnet test tokens of the Trade tab's 59 markets.
 * Buy and sell are one user signature each; the server only pre-signs the oracle's price
 * post at the front of the transaction, and desk_spot fills at that mark ± spread.
 * Holdings are read from chain (Token-2022 balances), not from the database.
 */
import type { FastifyInstance } from "fastify";
import { address, createNoopSigner, type Address, type Instruction } from "@solana/kit";
import { symbols } from "@desk/db";
import {
  associatedTokenAddress,
  isWeekendUtc,
  spot,
  spotPdas,
  spotTokensForUsdc,
  spotUsdcForTokens,
  spotValueAtMark,
  token2022Ata,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@desk/sdk";
import {
  collateralHaircutBps,
  MAINNET_EQUIVALENT,
  SPOT_DEFAULTS,
  StockBuildRequest,
  StockQuoteRequest,
  type AssetClass,
  type StockList,
  type StockQuote,
  type StockRow,
} from "@desk/shared";
import type { Deps } from "../deps.js";
import { countryOf } from "./trades.js";
import { userTx } from "./hours.js";

const E8 = 1e8;
const SLIPPAGE_BPS = 100n;
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const programAddress = address(process.env.DESK_SPOT_PROGRAM_ID || SPOT_DEFAULTS.programId);
const symStr = (b: ArrayLike<number>) =>
  new TextDecoder().decode(Uint8Array.from(b)).replace(/\0+$/, "");
const fmtUsd = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n < 10 ? 4 : 2 })}`;

/**
 * Stale-while-revalidate: within ttl, the cached value; after it, the last good value at once
 * while one refresh runs behind it (devnet RPC is ~1 s a call, so waiting made pages slow).
 * Past 20x ttl, callers wait for the refresh. Errors keep the last good value.
 */
function cached<T>(ttlMs: number, load: () => Promise<T>) {
  let good: { at: number; v: T } | null = null;
  let inflight: Promise<T> | null = null;
  return (): Promise<T> => {
    const age = good ? Date.now() - good.at : Infinity;
    if (good && age < ttlMs) return Promise.resolve(good.v);
    inflight ??= load()
      .then((v) => ((good = { at: Date.now(), v }), v))
      .finally(() => (inflight = null));
    if (good && age < ttlMs * 20) {
      inflight.catch((e) => console.warn("refresh failed", (e as Error).message));
      return Promise.resolve(good.v);
    }
    return inflight;
  };
}

/** The same, per key (per wallet). */
function cachedBy<T>(ttlMs: number, load: (k: string) => Promise<T>) {
  const m = new Map<string, () => Promise<T>>();
  return (k: string) => {
    let f = m.get(k);
    if (!f) {
      if (m.size > 500) m.clear();
      f = cached(ttlMs, () => load(k));
      m.set(k, f);
    }
    return f();
  };
}

/** Prices: refresh in the background once loaded; only the first call waits. */
const pricesSoon = (deps: Deps) =>
  deps.prices.ageS() < 120 ? (void deps.prices.ensureFresh().catch(() => {}), Promise.resolve()) : deps.prices.ensureFresh().catch(() => {});

type SpotSym = spot.SpotSymbol & { address: Address; symbolStr: string };

function spotReads(deps: Deps) {
  const config = cached(5_000, async () => {
    const [pda] = await spot.findConfigPda({ programAddress });
    const c = await spot.fetchMaybeConfig(deps.chain.rpc, pda);
    return c.exists ? c.data : null;
  });
  const syms = cached(5_000, async () => {
    const accs = await deps.chain.rpc
      .getProgramAccounts(programAddress, {
        encoding: "base64",
        filters: [
          {
            memcmp: {
              offset: 0n,
              bytes: Buffer.from(spot.SPOT_SYMBOL_DISCRIMINATOR).toString("base64") as never,
              encoding: "base64",
            },
          },
        ],
      })
      .send();
    const dec = spot.getSpotSymbolDecoder();
    const out = new Map<string, SpotSym>();
    for (const a of accs) {
      const d = dec.decode(Buffer.from(a.account.data[0], "base64"));
      const s = symStr(d.symbol);
      out.set(s, { ...d, address: a.pubkey, symbolStr: s });
    }
    return out;
  });
  return { config, syms };
}

/** Token-2022 balances of `owner`, by mint. */
async function holdings(deps: Deps, owner: string): Promise<Map<string, bigint>> {
  const r = await deps.chain.rpc
    .getTokenAccountsByOwner(
      address(owner),
      { programId: TOKEN_2022_PROGRAM_ADDRESS },
      { encoding: "jsonParsed" },
    )
    .send();
  const m = new Map<string, bigint>();
  for (const a of r.value) {
    const info = (
      a.account.data as unknown as {
        parsed: { info: { mint: string; tokenAmount: { amount: string } } };
      }
    ).parsed.info;
    m.set(info.mint, (m.get(info.mint) ?? 0n) + BigInt(info.tokenAmount.amount));
  }
  return m;
}

async function walletNetUsd(deps: Deps, owner: string): Promise<bigint> {
  const [pda] = await spot.findWalletPda({ user: address(owner) }, { programAddress });
  const w = await spot.fetchMaybeWalletSpot(deps.chain.rpc, pda);
  return w.exists ? w.data.netUsd : 0n;
}

async function reserveBalance(deps: Deps, reserve: Address): Promise<bigint> {
  const r = await deps.chain.rpc
    .getTokenAccountBalance(reserve)
    .send()
    .catch(() => null);
  return r ? BigInt(r.value.amount) : 0n;
}

function spreadNow(cfg: spot.Config, nowS: number): { spreadBps: number; offHours: boolean } {
  const offHours = !cfg.sessionOpen || isWeekendUtc(nowS);
  return { spreadBps: offHours ? cfg.spreadOffhoursBps : cfg.spreadSessionBps, offHours };
}

type QuoteIn = {
  symbol: string;
  side: "BUY" | "SELL";
  amountUsd?: number;
  tokens?: string;
  user?: string;
};

async function quote(
  deps: Deps,
  reads: ReturnType<typeof spotReads>,
  q: QuoteIn,
): Promise<StockQuote | { status: number; error: string }> {
  const [cfg, syms] = await Promise.all([reads.config(), reads.syms()]);
  if (!cfg) return { status: 503, error: "Stocks aren't set up on this network yet." };
  const s = syms.get(q.symbol);
  if (!s) return { status: 404, error: "no such symbol" };
  await deps.prices.ensureFresh().catch(() => {});
  const p = deps.prices.get(q.symbol);
  const mark = p?.priceE8 ?? 0n;
  const nowS = Math.floor(deps.now().getTime() / 1000);
  const { spreadBps, offHours } = spreadNow(cfg, nowS);
  const ticker = `${q.symbol}x`;

  let tokens = 0n;
  let usdc = 0n;
  let reason: string | null = null;
  if (q.side === "BUY") {
    const amt = q.amountUsd ?? 0;
    if (amt < SPOT_DEFAULTS.minUsd || amt > SPOT_DEFAULTS.maxUsd) {
      return {
        status: 422,
        error: `Amount must be between $${SPOT_DEFAULTS.minUsd} and $${SPOT_DEFAULTS.maxUsd}.`,
      };
    }
    usdc = BigInt(Math.round(amt * 1e6));
    if (mark > 0n) tokens = spotTokensForUsdc(usdc, mark, spreadBps);
  } else {
    tokens = BigInt(q.tokens ?? "0");
    if (tokens <= 0n) return { status: 422, error: "Enter how much to sell." };
    if (mark > 0n) usdc = spotUsdcForTokens(tokens, mark, spreadBps);
  }

  if (!s.active) reason = `${ticker} isn't trading right now.`;
  else if (!p?.fresh || mark <= 0n) reason = "Prices are paused. Try again shortly.";
  else if (q.side === "BUY" && cfg.paused)
    reason = "Buying is paused right now. Selling still works.";
  else if (q.side === "BUY" && spotValueAtMark(s.outstanding + tokens, mark) > s.maxOutstandingUsd)
    reason = `${ticker} is at its devnet limit. Try a smaller amount.`;
  else if (q.side === "SELL" && usdc <= 0n) reason = "That's too small to sell.";
  else if (q.side === "SELL" && (await reserveBalance(deps, s.reserve)) < usdc)
    reason = `Sells of ${ticker} are paused while its reserve is topped up.`;

  if (!reason && q.user) {
    if (q.side === "BUY") {
      const net = await walletNetUsd(deps, q.user);
      if (net + usdc > cfg.maxWalletUsd) {
        const room = cfg.maxWalletUsd > net ? cfg.maxWalletUsd - net : 0n;
        reason = `Devnet limit: you can buy $${(Number(room) / 1e6).toFixed(2)} more in total.`;
      } else if ((await deps.chain.usdcBalance(q.user)) < usdc)
        reason = "Not enough USDC in your wallet for this amount.";
    } else {
      const held = (await holdings(deps, q.user)).get(s.mint) ?? 0n;
      if (held < tokens) reason = `You hold ${(Number(held) / 1e6).toFixed(6)} ${ticker}.`;
    }
  }

  const out = q.side === "BUY" ? tokens : usdc;
  const markN = Number(mark) / E8;
  const fillPrice = markN * (q.side === "BUY" ? 1 + spreadBps / 10_000 : 1 - spreadBps / 10_000);
  const priceLabel = offHours
    ? `Weekend price: Phoenix order book, ${fmtUsd(markN)} · spread ${(spreadBps / 100).toFixed(2)}%`
    : `Price: Phoenix mark, ${fmtUsd(markN)} · spread ${(spreadBps / 100).toFixed(2)}%`;
  return {
    symbol: q.symbol,
    ticker,
    side: q.side,
    markPrice: markN,
    spreadBps,
    fillPrice,
    tokens: tokens.toString(),
    usdc: usdc.toString(),
    minOut: ((out * (10_000n - SLIPPAGE_BPS)) / 10_000n).toString(),
    offHours,
    priceLabel,
    tradable: reason === null && out > 0n,
    reason: reason ?? (out > 0n ? null : "That's too small."),
  };
}

export async function stocksRoutes(app: FastifyInstance, deps: Deps) {
  const reads = spotReads(deps);
  const heldOf = cachedBy(8_000, (u: string) => holdings(deps, u));
  const roomOf = cachedBy(8_000, (u: string) => walletNetUsd(deps, u));
  void Promise.all([reads.config(), reads.syms()]).catch(() => {});

  app.get("/stocks", async (req, reply) => {
    const user = (req.query as { user?: string }).user;
    const [cfg, syms, rows, held, net] = await Promise.all([
      reads.config(),
      reads.syms(),
      deps.db.select().from(symbols),
      user ? heldOf(user) : Promise.resolve(null),
      user ? roomOf(user) : Promise.resolve(null),
      pricesSoon(deps),
    ]);
    if (!cfg) return reply.code(503).send({ error: "Stocks aren't set up on this network yet." });
    const meta = new Map(rows.map((r) => [r.symbol, r]));
    const stocks: StockRow[] = [...syms.values()]
      .filter((s) => meta.has(s.symbolStr))
      .map((s) => {
        const r = meta.get(s.symbolStr)!;
        const p = deps.prices.get(s.symbolStr);
        return {
          symbol: s.symbolStr,
          ticker: `${s.symbolStr}x`,
          name: `${r.name} (desk test)`,
          assetClass: r.assetClass as AssetClass,
          mint: s.mint,
          price: p ? Number(p.priceE8) / E8 : null,
          fresh: !!p?.fresh,
          mainnet: MAINNET_EQUIVALENT[s.symbolStr] ?? null,
          held: held ? (held.get(s.mint) ?? 0n).toString() : null,
          active: s.active && r.active,
        };
      })
      .sort((a, b) => a.symbol.localeCompare(b.symbol));
    const { spreadBps, offHours } = spreadNow(cfg, Math.floor(deps.now().getTime() / 1000));
    let walletRoom: string | null = null;
    if (user && net !== null) {
      walletRoom = (cfg.maxWalletUsd > net ? cfg.maxWalletUsd - net : 0n).toString();
    }
    const out: StockList = { stocks, spreadBps, offHours, walletRoom };
    return out;
  });

  app.post("/stocks/quote", async (req, reply) => {
    const body = StockQuoteRequest.safeParse(req.body);
    if (!body.success)
      return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const q = await quote(deps, reads, body.data);
    if ("status" in q) return reply.code(q.status).send({ error: q.error });
    return q;
  });

  app.post("/stocks/build", async (req, reply) => {
    const body = StockBuildRequest.safeParse(req.body);
    if (!body.success)
      return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const country = countryOf(req);
    if (
      (country && deps.config.blockedCountries.has(country)) ||
      (!country && process.env.GEOFENCE_STRICT === "1")
    ) {
      return reply.code(451).send({ error: "desk.sol isn't available where you are." });
    }
    const q = await quote(deps, reads, body.data);
    if ("status" in q) return reply.code(q.status).send({ error: q.error });
    if (!q.tradable) return reply.code(409).send({ error: q.reason });

    const owner = address(body.data.user);
    const user = createNoopSigner(owner);
    const s = (await reads.syms()).get(q.symbol)!;
    const { mint, reserve, spotSymbol } = await spotPdas(programAddress, q.symbol);
    const usdcMint = deps.config.mint;
    const accounts = {
      user,
      spotSymbol,
      simMarket: s.simMarket,
      mint,
      reserve,
      usdcMint,
      userUsdc: await associatedTokenAddress(owner, usdcMint),
      userToken: await token2022Ata(owner, mint),
      usdcTokenProgram: TOKEN,
      token2022Program: TOKEN_2022_PROGRAM_ADDRESS,
    };
    const ix =
      q.side === "BUY"
        ? await spot.getBuyInstructionAsync(
            { ...accounts, usdcIn: BigInt(q.usdc), minTokensOut: BigInt(q.minOut) },
            { programAddress },
          )
        : await spot.getSellInstructionAsync(
            { ...accounts, tokens: BigInt(q.tokens), minUsdcOut: BigInt(q.minOut) },
            { programAddress },
          );
    return { quote: q, tx: await userTx(deps, q.symbol, user, [ix], null) };
  });
}

/**
 * S4: the `desk_spot.sell` instruction that turns `owner`'s `<symbol>x` into at least `need`
 * USDC at the current mark (one price post in the same transaction), within the collateral
 * haircut. Returns an error string when it can't.
 */
export async function sellToCover(
  deps: Deps,
  symbol: string,
  assetClass: string,
  need: bigint,
  owner: Address,
): Promise<{ ix: Instruction; tokens: bigint; usdc: bigint; haircutBps: number } | { error: string }> {
  const reads = spotReads(deps);
  const ticker = `${symbol}x`;
  const probe = await quote(deps, reads, { symbol, side: "SELL", tokens: "1000000", user: owner });
  if ("status" in probe) return { error: probe.error };
  const mark = BigInt(Math.round(probe.markPrice * 1e8));
  if (mark <= 0n) return { error: "Prices are paused. Try again shortly." };
  const spread = BigInt(probe.spreadBps);
  // Smallest token amount whose sale pays ≥ need (spotUsdcForTokens floors).
  let tokens = (need * 100_000_000n * 10_000n + mark * (10_000n - spread) - 1n) / (mark * (10_000n - spread));
  while (spotUsdcForTokens(tokens, mark, Number(spread)) < need) tokens += 1n;
  const q = await quote(deps, reads, { symbol, side: "SELL", tokens: tokens.toString(), user: owner });
  if ("status" in q) return { error: q.error };
  if (!q.tradable) return { error: q.reason ?? `Can't sell ${ticker} right now.` };
  const held = (await holdings(deps, owner)).get((await reads.syms()).get(symbol)!.mint) ?? 0n;
  const haircutBps = collateralHaircutBps(symbol, assetClass);
  const usable = (spotValueAtMark(held, mark) * BigInt(10_000 - haircutBps)) / 10_000n;
  if (usable < need) return { error: `Your ${ticker} can pay up to ${(Number(usable) / 1e6).toFixed(2)} USDC (after a ${haircutBps / 100}% haircut).` };

  const s = (await reads.syms()).get(symbol)!;
  const { mint, reserve, spotSymbol } = await spotPdas(programAddress, symbol);
  const usdcMint = deps.config.mint;
  const ix = await spot.getSellInstructionAsync(
    {
      user: createNoopSigner(owner),
      spotSymbol,
      simMarket: s.simMarket,
      mint,
      reserve,
      usdcMint,
      userUsdc: await associatedTokenAddress(owner, usdcMint),
      userToken: await token2022Ata(owner, mint),
      usdcTokenProgram: TOKEN,
      token2022Program: TOKEN_2022_PROGRAM_ADDRESS,
      tokens,
      minUsdcOut: need,
    },
    { programAddress },
  );
  return { ix, tokens, usdc: BigInt(q.usdc), haircutBps };
}
