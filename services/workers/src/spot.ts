/**
 * Stocks flow workers (PRD-stocks §5).
 *
 * spot-session: keeps desk_spot's `session_open` flag in line with the US equity session
 * from Phoenix's calendar, so buys and sells use the in-session spread only while the
 * Phoenix mark is the external market price (R7). The program also forces the off-hours
 * spread on UTC weekends on its own.
 */
import { address } from "@solana/kit";
import { spot } from "@desk/sdk";
import {
  addDays,
  etDate,
  externalIntervals,
  SPOT_DEFAULTS,
  type PhoenixCalendar,
} from "@desk/shared";
import { fetchPhoenixCalendar, PhoenixClient } from "@desk/venues";
import { log } from "./lib/chain.js";
import { rpc, send } from "./lib/kit.js";
import type { Ctx } from "./settlement.js";

const programAddress = address(process.env.DESK_SPOT_PROGRAM_ID || SPOT_DEFAULTS.programId);
const phx = new PhoenixClient();

/**
 * True while Phoenix's equity mark is the external market price at `now` (any non-INTERNAL
 * window of its calendar, overnight sessions included). No calendar ⇒ false: the wider
 * spread is the safe side.
 */
export function equitySessionOpen(cal: PhoenixCalendar | null, now: Date): boolean {
  if (!cal) return false;
  const day = etDate(now);
  const t = now.getTime();
  return externalIntervals("equities", cal, addDays(day, -1), addDays(day, 1)).some(
    ([a, b]) => t >= a && t < b,
  );
}

async function equityCalendar(): Promise<PhoenixCalendar | null> {
  const ms = await phx.markets();
  const uri =
    ms.find((m) => m.symbol === "SPY")?.metadata.calendar?.calendarUri ??
    ms.find((m) => m.metadata.calendar?.calendarUri)?.metadata.calendar?.calendarUri;
  return uri ? fetchPhoenixCalendar(uri).catch(() => null) : null;
}

export async function spotSession(ctx: Pick<Ctx, "oracle" | "now">): Promise<void> {
  const [configPda] = await spot.findConfigPda({ programAddress });
  const cfg = await spot.fetchMaybeConfig(rpc(), configPda);
  if (!cfg.exists) return; // desk_spot not bootstrapped in this environment
  const open = equitySessionOpen(await equityCalendar(), ctx.now());
  if (cfg.data.sessionOpen === open) return;
  const ix = await spot.getSetSessionInstructionAsync(
    { oracleAuthority: ctx.oracle, open },
    { programAddress },
  );
  const sig = await send([ix], ctx.oracle);
  log("spot-session", "set", { open, sig });
}
