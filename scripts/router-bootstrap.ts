/**
 * Devnet bootstrap for desk_router (PRD D3, v2 V2.2). Idempotent: creates Config and the
 * v2 HourConfig if missing, otherwise brings them in line with the values below. Uses the Codama client from @desk/sdk.
 *
 *   pnpm tsx scripts/router-bootstrap.ts
 *
 * Roles: admin owns Config; keeper closes trades at window end; resolver is the pm-AMM
 * market creator (pm-AMM only lets a market's creator resolve it).
 */
import "dotenv/config";
import { address } from "@solana/kit";
import { router } from "@desk/sdk";
import { CAPS, HOUR_DEFAULTS, MUSDC_MINT_DEVNET, PMAMM_PROGRAM_ID, WINDOW_DEFAULTS } from "@desk/shared";
import { loadSigner } from "./lib/keys.js";
import { rpc, send } from "./lib/kit.js";

const programAddress = address(process.env.DESK_ROUTER_PROGRAM_ID || router.DESK_ROUTER_PROGRAM_ADDRESS);
const simProgram = address(process.env.DESK_PERP_SIM_PROGRAM_ID ?? "");
const mint = address(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const [admin, keeper, resolver] = await Promise.all([loadSigner("admin"), loadSigner("keeper"), loadSigner("resolver")]);

const want: router.ConfigParamsArgs = {
  keeper: keeper.address,
  marketCreator: resolver.address,
  simProgram,
  pmProgram: address(PMAMM_PROGRAM_ID),
  maxLossCap: BigInt(CAPS.maxLossPerTradeUsd) * 1_000_000n,
  forceCloseGraceS: WINDOW_DEFAULTS.forceCloseGraceS,
  paused: false,
};

const [configPda] = await router.findConfigPda({ programAddress });
const existing = await router.fetchMaybeConfig(rpc, configPda);
if (!existing.exists) {
  const ix = await router.getInitConfigInstructionAsync({ admin, mint, args: want }, { programAddress });
  console.log(`init_config ${await send([ix], admin)}`);
} else {
  const c = existing.data;
  const same =
    c.keeper === want.keeper &&
    c.marketCreator === want.marketCreator &&
    c.simProgram === want.simProgram &&
    c.pmProgram === want.pmProgram &&
    c.maxLossCap === want.maxLossCap &&
    c.forceCloseGraceS === want.forceCloseGraceS &&
    c.paused === want.paused;
  if (same) console.log(`config up to date: ${configPda}`);
  else {
    const ix = await router.getUpdateConfigInstructionAsync({ admin, args: want }, { programAddress });
    console.log(`update_config ${await send([ix], admin)}`);
  }
}

const c = await router.fetchConfig(rpc, configPda);
const ok =
  c.data.admin === admin.address &&
  c.data.mint === mint &&
  c.data.keeper === keeper.address &&
  c.data.marketCreator === resolver.address &&
  c.data.simProgram === simProgram &&
  c.data.maxLossCap === want.maxLossCap;
console.log(`config ${configPda}`);
console.log(`  admin ${c.data.admin}\n  keeper ${c.data.keeper}\n  marketCreator ${c.data.marketCreator}`);
console.log(`  sim ${c.data.simProgram}\n  pm ${c.data.pmProgram}\n  mint ${c.data.mint}`);
console.log(`  maxLossCap ${c.data.maxLossCap}  grace ${c.data.forceCloseGraceS}s  paused ${c.data.paused}`);
// ---- v2 HourConfig (set_hour_config is create-or-update).
const wantHour: router.SetHourConfigInstructionDataArgs = {
  hourlyCutoffS: HOUR_DEFAULTS.hourlyCutoffS,
  refundCutoffS: HOUR_DEFAULTS.refundCutoffS,
  refundCloseLeadS: HOUR_DEFAULTS.refundCloseLeadS,
  maxHourAmount: BigInt(HOUR_DEFAULTS.maxHourAmountUsd) * 1_000_000n,
};
const [hourPda] = await router.findHourConfigPda({ programAddress });
const curHour = await router.fetchMaybeHourConfig(rpc, hourPda);
const hourSame =
  curHour.exists &&
  curHour.data.hourlyCutoffS === wantHour.hourlyCutoffS &&
  curHour.data.refundCutoffS === wantHour.refundCutoffS &&
  curHour.data.refundCloseLeadS === wantHour.refundCloseLeadS &&
  curHour.data.maxHourAmount === wantHour.maxHourAmount;
if (!hourSame) {
  const ix = await router.getSetHourConfigInstructionAsync({ admin, ...wantHour }, { programAddress });
  console.log(`set_hour_config ${await send([ix], admin)}`);
}
const h = (await router.fetchHourConfig(rpc, hourPda)).data;
const hourOk =
  h.hourlyCutoffS === wantHour.hourlyCutoffS &&
  h.refundCutoffS === wantHour.refundCutoffS &&
  h.refundCloseLeadS === wantHour.refundCloseLeadS &&
  h.maxHourAmount === wantHour.maxHourAmount;
console.log(`hour config ${hourPda}`);
console.log(`  hourlyCutoff ${h.hourlyCutoffS}s  refundCutoff ${h.refundCutoffS}s  closeLead ${h.refundCloseLeadS}s  maxHourAmount ${h.maxHourAmount}`);

console.log(ok && hourOk ? "CHECK PASSED" : "CHECK FAILED");
process.exit(ok && hourOk ? 0 : 1);
