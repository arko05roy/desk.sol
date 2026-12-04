# Operations

How desk.sol's backend runs outside a laptop. Status: everything below exists in the repo and
was run locally in containers. The hosted staging/prod environments are not set up yet; they
need accounts (see "Still to set up").

## Processes

One image (`infra/Dockerfile`), several processes:

| Process | Command | Instances |
|---|---|---|
| api | default `CMD` | 1+ (stateless) |
| workers | `node --import ./services/workers/dist/instrument.js services/workers/dist/runner.js` | **exactly 1** per environment |
| price-relay (devnet only) | `node --import ./services/workers/dist/instrument.js services/workers/dist/price-relay.js` | 1 |
| migrations | `node packages/db/dist/migrate.js` | run before each deploy (idempotent) |

Plus Postgres 16 and Redis 7.

Run only one workers process per environment. Its jobs are safe to retry, but two runners
would race on market creation, and each would pay its own transaction fees.

## Environments

| | devnet (today) | staging | prod |
|---|---|---|---|
| Cluster | devnet | devnet | mainnet-beta |
| Perp venue | desk_perp_sim + price relay | desk_perp_sim + price relay | Phoenix (F-phase) |
| Programs | own deploy | **separate deploy** (own program IDs) | separate deploy |
| Database / Redis | local docker | own | own |
| Keys | `keys/*.json` | secrets manager | secrets manager |
| `PROTECTION_SEED_USD` | 150 | 150 | 5000 (default) |

Staging and prod each get their own program deployments, so a staging test can never
touch prod config or funds. Each environment runs its own `scripts/router-bootstrap.ts`
against its own keys.

## Configuration

Everything is configured through environment variables (`.env.example` lists them all).

**Secrets.** Keep these in the secrets manager only, never in the repo or the image:
- `KEY_ADMIN`, `KEY_KEEPER`, `KEY_RESOLVER`, `KEY_ORACLE`: each a JSON byte array. The
  workers read them in `loadRole()`.
- `DATABASE_URL`, `REDIS_URL`, `RPC_URL`: the RPC URL holds the provider key.
- `TELEGRAM_BOT_TOKEN`, `SENTRY_DSN`.

**Which process needs which key:**

| Process | Keys |
|---|---|
| api | none (it never signs) |
| workers | admin (lookup tables), keeper (closes and claims), resolver (creates and resolves markets) |
| price-relay | oracle |

**Program IDs.** `DESK_ROUTER_PROGRAM_ID` and `DESK_PERP_SIM_PROGRAM_ID`. The API and the
workers read the mint, the sim program and the market creator from the router's on-chain
Config, so those can't drift from what the program enforces.

## Monitoring and alerts

**Logs.** One JSON line per event: `{ts, worker, msg, ...}`.

**Alerts.** The workers raise these. Each alert key pages at most once per
`ALERT_REPEAT_S` (30 min):

| Alert | Fires when |
|---|---|
| `max-loss invariant breached` | a settled trade lost more than its max loss. Also written to `audit_log`. |
| `keeper lag` | a perp leg is still open 5 min after window close |
| `resolver lag` | a protection market is unresolved 15 min after its endTs |
| `stale prices` | a moment is inside its trading window and its on-chain price is older than 60 s |
| `pm market resolved against the rule` | the on-chain outcome differs from the published rule |
| `worker jobs failing` | 3 or more jobs failed in one tick |

**Where alerts go.** Always to the log, plus:
- Telegram, when `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set;
- `ALERT_WEBHOOK_URL`, as a JSON POST;
- Sentry, when `SENTRY_DSN` is set. Errors in both processes are reported too.

**Uptime checks.** Point the uptime monitor at:
- `GET /health`: Redis and price freshness, for the load balancer;
- `GET /status`: the public status page data;
- `GET /invariants`: the latest invariant report.

## Public pages

- `GET /status`: four components, each `operational`, `degraded` or `down`:

  | Component | Down when |
  |---|---|
  | api | the database is unreachable |
  | prices | the last price read is older than 30 s |
  | settlement | the workers' heartbeat is older than 60 s |
  | maxLossGuarantee | the invariant has any breach |

- `GET /resolutions`: the public resolver log. Each resolution carries its rule, both
  reference prices (with Phoenix timestamp and mainnet slot), the move, the outcome and the
  transaction. Test moments are excluded.

The frontend renders both pages; see the frontend phase.

## Backups

`.github/workflows/backup.yml` runs `pg_dump` daily at 03:17 UTC for prod and staging and keeps
30 days as workflow artifacts. Set the repository secrets `PROD_DATABASE_URL` and
`STAGING_DATABASE_URL`. Until they're set, it skips.

The database can be rebuilt without a backup: trades, markets and resolutions all live on
chain. A backup keeps the audit log, the expected-move evidence and the date confirmations.

To restore a dump: `pg_restore --no-owner -d "$DATABASE_URL" desk-prod-YYYY-MM-DD.dump`.

## CI

`.github/workflows/ci.yml` runs on every push to main and on every PR:

| Job | What it checks |
|---|---|
| typescript | lint, build, typecheck, unit tests |
| migrations | apply on an empty Postgres, apply again (idempotent), then confirm the schema has no un-generated changes |
| programs | build both programs with Agave 4.4.2 (SBPF v3), dump the pm-AMM and Metaplex fixtures from devnet, run the LiteSVM tests |
| image | `docker build` |

## Third-party patch

`patches/@pm-amm__sdk@0.2.0.patch` changes how `@pm-amm/sdk` imports from
`@anchor-lang/core`. Its published ESM build imports names from that CommonJS package, which
works under tsx and bundlers but not under plain Node, so the production image failed to
start. pnpm reapplies the patch on install. Remove it when the SDK ships a fix.

## Runbook

**Keeper lag.**
1. Check the workers' logs for `keeper close failed`.
2. After `window_close` + 30 min, anyone can call `force_close`. The funds are never stuck.

**Resolver lag.**
- Look for `waiting for reference prices`: a snapshot was missed because prices were stale.
- Fix the price relay. The resolver keeps retrying, and evidence marks the late snapshot.

**Invariant breach.** Stop the workers and the API's `/trades/build`:
- set `BLOCKED_COUNTRIES` to all countries, or
- take the API down.

Then investigate from `audit_log` and the trade account. It's a product-breaking bug: tell
users on the status page.

**Rotating a worker key.**
1. Update the router Config with `update_config`: keeper, or market creator for the resolver.
2. Swap the secret and restart the workers.

Markets created before the rotation keep their old creator. Resolve them before rotating the
resolver key.

## Still to set up (needs accounts)

- Hosting for the api, workers and price-relay processes, plus managed Postgres and Redis,
  for staging and prod.
- Secrets manager entries per environment.
- Staging program deployment and its `router-bootstrap`.
- Sentry project, Telegram bot and chat, and an uptime monitor.
- Repository secrets for backups.
