/**
 * Hourly claimer and invariant checker (PRD v2 §1 I1–I3, §6.3 steps 6 and 8; V3.4).
 *
 *   hour-claimer       claim_hour for every open HourPosition on a resolved hour (to the user).
 *   refund-claimer     claim_protection for every refunded trade whose touch market resolved
 *                      (v1's claimer only knows v1 protection markets).
 *   cover-claimer      claim_cover for every open Cover whose touch market resolved (v4: cover
 *                      bought for a position that was already open).
 *   hour-invariants    I1 debit ≤ amount; I2 liquidated ⇒ refunded; I3 every hour resolved by
 *                      its rule (replayed from price_posts) and paid accordingly; plus the vault
 *                      report (LP P&L and fees per hour, per symbol, by session and weekend).
 */
import { address, getBase58Decoder, getBase64Encoder, type Address, type Base58EncodedBytes, type KeyPairSigner } from "@solana/kit";
import { PublicKey, type Connection } from "@solana/web3.js";
import { gte, hours, inArray, symbols, vaultLedger, type Db } from "@desk/db";
import { buildClaimCover, buildClaimHour, momentAccounts, pmMarketAccounts, router, symbolLookupTableAddresses, tradeAccounts } from "@desk/sdk";
import type { PmAmmVenue, SimClient } from "@desk/venues";
import { log } from "../lib/chain.js";
import { decodeMomentId, rpc, send } from "../lib/kit.js";
import { hourEvidence } from "./resolver.js";

export interface SettleCtx {
  db: Db;
  now: () => Date;
  routerProgram: Address;
  mint: Address;
  pm: PmAmmVenue;
  sim: SimClient;
  keeper: KeyPairSigner;
  creator: KeyPairSigner;
}

type HourRow = typeof hours.$inferSelect;
const SETTLED_STATES = ["RESOLVED", "LP_RECLAIMED"];
/** Replaying every hour each tick is wasteful; hours resolved within this window are replayed. */
const REPLAY_WINDOW_MS = Number(process.env.I3_REPLAY_WINDOW_S ?? 6 * 3600) * 1000;

async function programAccounts<T>(program: Address, disc: Uint8Array, size: number, decode: (b: Uint8Array) => T): Promise<{ address: Address; data: T }[]> {
  const accounts = await rpc()
    .getProgramAccounts(program, {
      encoding: "base64",
      filters: [{ memcmp: { offset: 0n, bytes: getBase58Decoder().decode(disc) as Base58EncodedBytes, encoding: "base58" } }, { dataSize: BigInt(size) }],
    })
    .send();
  const b64 = getBase64Encoder();
  return accounts.map((a) => ({ address: a.pubkey, data: decode(b64.encode((a.account.data as unknown as [string, string])[0]) as Uint8Array) }));
}

export const hourPositions = (program: Address) =>
  programAccounts(program, router.HOUR_POSITION_DISCRIMINATOR as Uint8Array, router.getHourPositionSize(), (b) => router.getHourPositionDecoder().decode(b));
export const refundLinks = (program: Address) =>
  programAccounts(program, router.REFUND_LINK_DISCRIMINATOR as Uint8Array, router.getRefundLinkSize(), (b) => router.getRefundLinkDecoder().decode(b));

export const covers = (program: Address) =>
  programAccounts(program, router.COVER_DISCRIMINATOR as Uint8Array, router.getCoverSize(), (b) => router.getCoverDecoder().decode(b));

const hoursByBook = async (db: Db, books: string[]): Promise<Map<string, HourRow>> =>
  new Map(books.length ? (await db.select().from(hours).where(inArray(hours.hourBook, books))).map((h) => [h.hourBook!, h]) : []);

// ─── claimer ─────────────────────────────────────────────────────────────────────────────

export async function hourClaimer(ctx: SettleCtx, positions?: Awaited<ReturnType<typeof hourPositions>>): Promise<number> {
  const open = (positions ?? (await hourPositions(ctx.routerProgram))).filter((p) => p.data.state === router.HourPositionState.Open);
  if (!open.length) return 0;
  const byBook = await hoursByBook(ctx.db, [...new Set(open.map((p) => p.data.hourBook))]);
  let claimed = 0;
  for (const p of open) {
    const h = byBook.get(p.data.hourBook);
    if (!h || !SETTLED_STATES.includes(h.state) || !h.updownMarket) continue;
    try {
      const updown = await pmMarketAccounts({ mint: ctx.mint, market: address(h.updownMarket), marketCreator: ctx.creator.address });
      const ix = await buildClaimHour({
        programs: { router: ctx.routerProgram, sim: address(ctx.sim.program.programId.toBase58()) },
        mint: ctx.mint,
        hourBook: p.data.hourBook,
        updown,
        caller: ctx.keeper,
        user: p.data.user,
        position: p.address,
      });
      const tx = await send([ix], ctx.keeper);
      log("hour-claimer", "claimed", { position: p.address, hour: h.id, side: router.Side[p.data.side], tx });
      claimed++;
    } catch (e) {
      log("hour-claimer", "claim failed", { position: p.address, hour: h.id, error: (e as Error).message.slice(0, 300) });
    }
  }
  return claimed;
}

/** Refunds: claim_protection on the touch market once it has resolved (YES pays, NO burns). */
export async function refundClaimer(ctx: SettleCtx): Promise<number> {
  const links = await refundLinks(ctx.routerProgram);
  if (!links.length) return 0;
  const books = await hoursByBook(ctx.db, [...new Set(links.map((l) => l.data.hourBook))]);
  const tables = new Map((await ctx.db.select().from(symbols)).map((s) => [s.symbol, s.hourLookupTable]));
  let claimed = 0;
  for (const l of links) {
    const h = books.get(l.data.hourBook);
    if (!h || !SETTLED_STATES.includes(h.state)) continue;
    try {
      const t = (await router.fetchEventTrade(rpc(), l.data.trade)).data;
      if (t.state !== router.TradeState.Open && t.state !== router.TradeState.PerpClosed) continue;
      const momentId = decodeMomentId(t.momentId as Uint8Array);
      const symbol = momentId.split("-")[0]!;
      const m = await momentAccounts({
        programs: { router: ctx.routerProgram, sim: address(ctx.sim.program.programId.toBase58()) },
        mint: ctx.mint,
        symbol,
        pmMarket: t.pmMarket,
        marketCreator: ctx.creator.address,
      });
      const ta = await tradeAccounts(m, t.user, momentId, t.nonce);
      const ix = await router.getClaimProtectionInstructionAsync(
        {
          caller: ctx.keeper,
          trade: l.data.trade,
          user: t.user,
          userUsdc: ta.userUsdc,
          mint: ctx.mint,
          pmProgram: m.programs.pm,
          pmMarket: t.pmMarket,
          yesMint: m.yesMint,
          noMint: m.noMint,
          pmVault: m.pmVault,
          escrowUsdc: ta.escrowUsdc,
          escrowYes: ta.escrowYes,
          escrowNo: ta.escrowNo,
        },
        { programAddress: ctx.routerProgram },
      );
      const table = tables.get(symbol);
      const alt = table
        ? { table: address(table), addresses: await symbolLookupTableAddresses({ programs: m.programs, mint: ctx.mint, symbol, marketCreator: ctx.creator.address }) }
        : undefined;
      const tx = await send([ix], ctx.keeper, alt);
      log("refund-claimer", "claimed", { trade: l.data.trade, hour: h.id, tx });
      claimed++;
    } catch (e) {
      log("refund-claimer", "claim failed", { trade: l.data.trade, hour: h.id, error: (e as Error).message.slice(0, 300) });
    }
  }
  return claimed;
}

/** Covers: claim_cover once the touch market has resolved (YES pays, NO burns). */
export async function coverClaimer(ctx: SettleCtx): Promise<number> {
  const open = (await covers(ctx.routerProgram)).filter((c) => c.data.state === router.CoverState.Open);
  if (!open.length) return 0;
  const books = await hoursByBook(ctx.db, [...new Set(open.map((c) => c.data.hourBook))]);
  let claimed = 0;
  for (const c of open) {
    const h = books.get(c.data.hourBook);
    if (!h || !SETTLED_STATES.includes(h.state)) continue;
    try {
      const touch = await pmMarketAccounts({ mint: ctx.mint, market: c.data.pmMarket, marketCreator: ctx.creator.address });
      const ix = await buildClaimCover({
        programs: { router: ctx.routerProgram, sim: address(ctx.sim.program.programId.toBase58()) },
        mint: ctx.mint,
        touch,
        caller: ctx.keeper,
        user: c.data.user,
        cover: c.address,
      });
      const tx = await send([ix], ctx.keeper);
      log("cover-claimer", "claimed", { cover: c.address, position: c.data.position, hour: h.id, tx });
      claimed++;
    } catch (e) {
      log("cover-claimer", "claim failed", { cover: c.address, hour: h.id, error: (e as Error).message.slice(0, 300) });
    }
  }
  return claimed;
}

// ─── invariants ──────────────────────────────────────────────────────────────────────────

export interface HourBreach {
  invariant: "I1" | "I2" | "I3";
  id: string;
  detail: string;
}

export interface VaultLine {
  hours: number;
  /** LP P&L: sum of ledger entries (base units, as strings). */
  pnl: string;
  fees: string;
}

export interface HourInvariantReport {
  checkedAt: string;
  i1: { positions: number; passed: number };
  i2: { refunded: number; liquidated: number; passed: number; pending: number };
  i3: { resolved: number; replayed: number; passed: number; paidChecked: number };
  breaches: HourBreach[];
  vault: { total: VaultLine; bySymbol: Record<string, VaultLine>; bySession: Record<string, VaultLine>; weekend: VaultLine; weekday: VaultLine };
}

/** Liquidation is recorded only in the sim's PositionClosed event; found via the position's txs. Final once seen. */
const liquidationCache = new Map<string, boolean>();
async function perpLiquidated(conn: Connection, sim: SimClient, position: string): Promise<boolean | null> {
  if (liquidationCache.has(position)) return liquidationCache.get(position)!;
  const sigs = await conn.getSignaturesForAddress(new PublicKey(position), { limit: 25 }, "confirmed");
  for (const s of sigs) {
    if (s.err) continue;
    const tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    const ev = tx ? sim.decodePositionClosed(tx).find((e) => e.position.toBase58() === position) : undefined;
    if (ev) {
      liquidationCache.set(position, ev.liquidated);
      return ev.liquidated;
    }
  }
  return null; // close not found (yet)
}

/** Weekend in ET: Saturday, Sunday, or Friday from 17:00 (FX close). */
function isWeekend(d: Date): boolean {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(d);
  const wd = parts.find((p) => p.type === "weekday")!.value;
  const hr = Number(parts.find((p) => p.type === "hour")!.value);
  return wd === "Sat" || wd === "Sun" || (wd === "Fri" && hr >= 17);
}

const line = (): { hours: number; pnl: bigint; fees: bigint } => ({ hours: 0, pnl: 0n, fees: 0n });
const out = (l: ReturnType<typeof line>): VaultLine => ({ hours: l.hours, pnl: l.pnl.toString(), fees: l.fees.toString() });

export async function vaultReport(db: Db): Promise<HourInvariantReport["vault"]> {
  const rows = await db.select().from(hours).where(inArray(hours.state, ["LP_RECLAIMED"]));
  const entries = rows.length ? await db.select().from(vaultLedger).where(inArray(vaultLedger.hourId, rows.map((r) => r.id))) : [];
  const per = new Map<string, { pnl: bigint; fees: bigint }>();
  for (const e of entries) {
    const x = per.get(e.hourId!) ?? { pnl: 0n, fees: 0n };
    x.pnl += e.usdcDelta;
    if (e.kind === "FEE") x.fees += e.usdcDelta;
    per.set(e.hourId!, x);
  }
  const total = line();
  const weekend = line();
  const weekday = line();
  const bySymbol: Record<string, ReturnType<typeof line>> = {};
  const bySession: Record<string, ReturnType<typeof line>> = {};
  for (const r of rows) {
    const x = per.get(r.id) ?? { pnl: 0n, fees: 0n };
    for (const l of [total, isWeekend(r.hourStart) ? weekend : weekday, (bySymbol[r.symbol] ??= line()), (bySession[r.session] ??= line())]) {
      l.hours++;
      l.pnl += x.pnl;
      l.fees += x.fees;
    }
  }
  const map = (o: Record<string, ReturnType<typeof line>>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, out(v)]));
  return { total: out(total), bySymbol: map(bySymbol), bySession: map(bySession), weekend: out(weekend), weekday: out(weekday) };
}

export async function hourInvariants(ctx: SettleCtx, positions?: Awaited<ReturnType<typeof hourPositions>>): Promise<HourInvariantReport> {
  const now = ctx.now();
  const breaches: HourBreach[] = [];
  const ps = positions ?? (await hourPositions(ctx.routerProgram));
  const books = await hoursByBook(ctx.db, [...new Set(ps.map((p) => p.data.hourBook))]);

  // I1: debit ≤ amount on every Hourly position.
  let i1 = 0;
  for (const p of ps) {
    if (p.data.debit <= p.data.amount) i1++;
    else breaches.push({ invariant: "I1", id: p.address, detail: `debit ${p.data.debit} > amount ${p.data.amount}` });
  }

  // I3 (payouts): a paid position got `tokens` iff its side won, else 0.
  let paidChecked = 0;
  for (const p of ps) {
    const h = books.get(p.data.hourBook);
    if (p.data.state !== router.HourPositionState.Paid || !h?.resolutionUpdown) continue;
    const won = (p.data.side === router.Side.Up) === (h.resolutionUpdown === "YES");
    const want = won ? p.data.tokens : 0n;
    paidChecked++;
    if (p.data.payout !== want) breaches.push({ invariant: "I3", id: p.address, detail: `paid ${p.data.payout}, ${won ? "winner" : "loser"} should get ${want}` });
  }

  // I3 (resolutions): replay recently resolved hours from price_posts.
  const resolved = await ctx.db.select().from(hours).where(inArray(hours.state, SETTLED_STATES));
  let replayed = 0;
  let i3 = 0;
  const recent = new Set(
    (await ctx.db.select({ id: hours.id }).from(hours).where(gte(hours.updatedAt, new Date(now.getTime() - REPLAY_WINDOW_MS)))).map((r) => r.id),
  );
  for (const h of resolved) {
    const ev = h.evidence as { updown?: string } | null;
    if (!ev?.updown) {
      breaches.push({ invariant: "I3", id: h.id, detail: "resolved without evidence" });
      continue;
    }
    if (!recent.has(h.id)) {
      i3++;
      continue;
    }
    try {
      const r = await hourEvidence(ctx.db, h);
      replayed++;
      const want = { updown: h.updownMarket ? r.updown : undefined, down: r.touchDown?.side, up: r.touchUp?.side };
      const got = { updown: h.resolutionUpdown?.toLowerCase(), down: h.resolutionTouchDown?.toLowerCase(), up: h.resolutionTouchUp?.toLowerCase() };
      if (want.updown === got.updown && want.down === got.down && want.up === got.up) i3++;
      else breaches.push({ invariant: "I3", id: h.id, detail: `replay ${JSON.stringify(want)} != stored ${JSON.stringify(got)}` });
    } catch (e) {
      breaches.push({ invariant: "I3", id: h.id, detail: `replay failed: ${(e as Error).message.slice(0, 200)}` });
    }
  }

  // I2: a refunded trade whose perp was liquidated has its touch market resolved YES and the refund paid.
  const links = await refundLinks(ctx.routerProgram);
  const linkBooks = await hoursByBook(ctx.db, [...new Set(links.map((l) => l.data.hourBook))]);
  const i2 = { refunded: links.length, liquidated: 0, passed: 0, pending: 0 };
  for (const l of links) {
    try {
      const t = (await router.fetchEventTrade(rpc(), l.data.trade)).data;
      if (t.state === router.TradeState.Open) {
        i2.pending++;
        continue;
      }
      const liq = await perpLiquidated(ctx.pm.connection, ctx.sim, t.perpPosition);
      if (liq === null) {
        i2.pending++;
        continue;
      }
      if (!liq) {
        i2.passed++;
        continue;
      }
      i2.liquidated++;
      const h = linkBooks.get(l.data.hourBook);
      const touched = t.side === router.Side.Up ? h?.resolutionTouchDown : h?.resolutionTouchUp;
      if (!touched) {
        i2.pending++;
        continue;
      }
      if (touched !== "YES") {
        breaches.push({ invariant: "I2", id: l.data.trade, detail: `perp liquidated but the ${t.side === router.Side.Up ? "down" : "up"} touch resolved ${touched}` });
      } else if (t.state === router.TradeState.Settled && t.protectionPayout === 0n) {
        breaches.push({ invariant: "I2", id: l.data.trade, detail: "touch resolved YES but no refund paid" });
      } else if (t.state === router.TradeState.Settled) {
        i2.passed++;
      } else {
        i2.pending++; // refund not claimed yet
      }
    } catch (e) {
      breaches.push({ invariant: "I2", id: l.data.trade, detail: `check failed: ${(e as Error).message.slice(0, 200)}` });
    }
  }

  return {
    checkedAt: now.toISOString(),
    i1: { positions: ps.length, passed: i1 },
    i2,
    i3: { resolved: resolved.length, replayed, passed: i3, paidChecked },
    breaches,
    vault: await vaultReport(ctx.db),
  };
}
