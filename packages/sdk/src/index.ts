/**
 * @desk/sdk: typed @solana/kit clients for desk_router and desk_perp_sim, generated with
 * Codama from the Anchor IDLs (`anchor build && node scripts/codama.mjs`). Don't edit
 * `src/generated` by hand.
 *
 * The two programs share names (Side, Config, findConfigPda), so each is a namespace:
 *   import { router, sim } from "@desk/sdk";
 *   router.getOpenEventTradeInstructionAsync({ ... });
 */
export * as router from "./generated/router/index.js";
export * as sim from "./generated/sim/index.js";
export * as spot from "./generated/spot/index.js";
export * as vault from "./generated/vault/index.js";
export * from "./trade.js";
export * from "./spot-helpers.js";
export * from "./vault-helpers.js";
export * from "./hours.js";
export * from "./api.js";
export * from "./legacy.js";
