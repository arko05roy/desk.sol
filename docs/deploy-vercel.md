# Deploying on Vercel Hobby (free, serverless)

Everything runs on request; nothing is always on. Decided 2026-12-05 (PRD E4).

| Piece | Where | Wakes up on |
|---|---|---|
| Web app (`frontend/`) | Vercel project `desk-web`, root `frontend` | page requests |
| API + workers (`deploy/api` → `@desk/api`) | Vercel project `desk-api`, root `deploy/api` | API requests and `/cron/*` pings |
| Postgres | Neon free (Vercel Marketplace) | — |
| Redis | Upstash free (Vercel Marketplace) | — |
| Scheduler | cron-job.org (every minute) + GitHub Actions `cron-ping.yml` (backup tick, hourly calendar, daily markets) | — |

## How prices stay fresh without a relay loop
The program refuses prices older than 60 s. There is no loop posting them any more:
- **Opens** carry their own price. `/trades/build` puts a `post_prices` instruction for that symbol (the Phoenix mark the quote used) at the front of the transaction, co-signed by the `oracle` key. The user's wallet adds the only other signature. A post that isn't newer than the on-chain one is skipped by the program, so it can't fail the open.
- **Ticks** (`/cron/tick`) run `relayRound()` before the jobs that need a price (snapshots, liquidator, keeper), and again if a tick runs past 30 s.
- **The API** reads Phoenix directly for quotes, the calendar and `/live` (cached 4 s per instance). A price counts as `fresh` only with 20 s to spare, so a user has time to sign.

What it costs: settlement and resolution land up to ~1 min after window close (the next ping), and an underwater position is liquidated on the next tick, not within 15 s. The max-loss cap doesn't depend on either: the sim never pays out more than the margin.

## Setup (once per environment: staging, prod)
1. `npm i -g vercel && vercel login`
2. **API project**: `cd deploy/api && vercel link` → new project `desk-api` (root directory `deploy/api`; keep "include files outside the root directory" on). Framework: Fastify (auto-detected from `server.ts`).
3. In the Vercel dashboard, add **Neon** and **Upstash Redis** to `desk-api` (Storage → Marketplace). Copy Neon's *pooled* URL into `DATABASE_URL` and Upstash's `rediss://` URL into `REDIS_URL`.
4. Env vars on `desk-api` (Production; repeat for Preview/staging with staging keys):
   - `RPC_URL`, `DESK_ROUTER_PROGRAM_ID`, `DESK_PERP_SIM_PROGRAM_ID`, `PMAMM_PROGRAM_ID`, `MUSDC_MINT`, `CLUSTER=devnet`
   - `KEY_ORACLE`, `KEY_KEEPER`, `KEY_RESOLVER`, `KEY_ADMIN` (JSON byte arrays, marked Sensitive)
   - `CRON_SECRET` (`openssl rand -hex 32`)
   - `CALENDAR_CACHE_DIR=/tmp/desk-cache` (the only writable path)
   - `SEC_USER_AGENT`, `PROTECTION_SEED_USD`, `RESOLVE_BUFFER_S`, `CORS_ORIGINS=https://<web domain>`, `DEPLOY_ENV`, optional `SENTRY_DSN`, `TELEGRAM_*`, `ALERT_WEBHOOK_URL`
5. Migrate once from your machine: `DATABASE_URL=<neon direct url> pnpm --filter @desk/db migrate`, then seed with `/cron/markets` and `/cron/calendar` (step 7).
6. `vercel --prod` (from `deploy/api`).
7. **Scheduler**:
   - cron-job.org: a job every minute, `POST https://<desk-api>/cron/tick`, header `Authorization: Bearer <CRON_SECRET>`, timeout 30 s is fine (the run continues server-side).
   - GitHub: repo secrets `DESK_API_URL`, `CRON_SECRET`; repo variable `CRON_PING_ENABLED=1`. Run the workflow by hand once with `markets`, then `calendar`.
8. **Web project**: `cd frontend && vercel link` → `desk-web` (root directory `frontend`; it's a pnpm workspace member, so keep "include files outside the root directory" on). Env: `NEXT_PUBLIC_API_URL=https://<desk-api>`, optional `NEXT_PUBLIC_RPC_URL` (defaults to public devnet) and `RPC_URL` for the server-side "Add funds" route. Add the web domain to the API's `CORS_ORIGINS`.
9. Check: `GET /status` shows every component operational after a few pings.

## Limits to know (Hobby)
- 300 s per function run. A tick that settles many trades at once could run long; each job is idempotent, so the next ping picks up the rest.
- Vercel's terms limit Hobby to non-commercial use: fine for the devnet beta, move off it before mainnet.
- If the WebSocket `/live` misbehaves on Vercel, the frontend should fall back to polling `GET /trades/:id` and `GET /moments/:id` every 2 s instead.
- **Keys on Vercel**: `KEY_ADMIN` pays for market-creator's lookup tables, and the same key is the router's upgrade authority. Before real users, move upgrade authority to a separate offline key (`solana program set-upgrade-authority`) so a leaked env var can't upgrade the program.

## The Docker path still works
`infra/Dockerfile` + `pnpm workers` + `pnpm --filter @desk/workers price-relay` is the always-on alternative (docs/ops.md).
