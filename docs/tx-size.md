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
