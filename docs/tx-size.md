# Event-trade transaction size (PRD §6.4, D4)

Measured 2026-12-05 on devnet with `scripts/d4-alt-check.ts`.

| Transaction | Without ALT | With the moment ALT | Limit |
|---|---|---|---|
| `open_event_trade` (CU-limit ix + open, 1 signer) | 1,032 B | **570 B** | 1,232 B |

- The moment ALT holds 18 addresses (`momentLookupTableAddresses` in `@desk/sdk`): router, sim and
  pm-AMM programs, mUSDC, router/sim config, sim vault, sim market, pm market, YES/NO mints, pm
  vault, DAO and creator fee ATAs, Token, ATA, System and Compute Budget programs.
- Per-user accounts stay static: user, trade PDA, user USDC ATA, sim position, three escrow ATAs.
- One transaction fits with 662 B to spare, so the 2-transaction fallback (§6.4) isn't needed.
  The open also fits without the ALT; the ALT keeps room for a priority-fee ix and future accounts.
- Compute: 731,609 CU on devnet for the open (the pm-AMM swap is most of it), under the 1.4M limit.
  `claim_protection` and `close_event_trade` are small.

Devnet run (market `7vRvXA6h…C8Kb`, ALT `2cyeAmnJ…uByj`): two trades opened ($17 max loss each,
debit $16.024), closed by the user, market resolved NO, claimed by the keeper on the user's behalf.
Realized losses $4.19 and $4.21, both within max loss.

# v2 transaction sizes (PRD v2 §5.4, V2.3)

Measured 2026-12-05: sizes offline with `scripts/v2-tx-size.ts` (real `@desk/sdk` builders, the
longest v2 symbol `WTIOIL`); compute in LiteSVM (`programs/desk_router/tests/litesvm.rs`) against
the dumped devnet pm-AMM.

| Transaction | Without ALT | With the symbol ALT | Signers | Compute |
|---|---|---|---|---|
| `take_hour` (CU-limit ix + take) | **872 B** | 627 B | user | ≈ 272k CU |
| price post + `open_event_trade` + `register_refunded_trade` | 1,285 B (too large) | **947 B** | user + oracle | ≈ 305k CU (LiteSVM; v1 open was 731k on devnet) |
| hour creation: price post + `initialize_market` + `deposit_liquidity` + `init_hour_book` | **1,066 B** | 883 B | oracle + market creator | 581k (50/50 start) – 843k (15% start) CU |
| `claim_hour` | small | | anyone | 35–50k CU |

- The **symbol ALT** (`symbolLookupTableAddresses` in `@desk/sdk`, 15 addresses) holds what every
  hour of a symbol shares: router, sim and pm-AMM programs, mUSDC, router Config and HourConfig,
  sim config/vault/market, DAO and creator fee ATAs, Token, ATA, System, Compute Budget. Hour
  accounts (book, touch market, YES/NO mints, vault) change hourly and are not in it.
- Only the refunded open needs the ALT. One per symbol is created once; no per-hour ALT.
- Every v2 transaction fits in one transaction; the two-transaction fallbacks in §5.4 are not needed.
