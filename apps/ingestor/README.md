# Polymarket Large Bet Ingestor

Node 20+/TypeScript service that ingests Polymarket trades with notional >= configured threshold into Postgres.

## Features

- Backfill mode with pagination and retry/backoff
- Live mode polling loop
- Saves normalized fields plus raw trade JSON
- Tracks wallet first-known trade and flags `is_first_bet`
- Market metadata sync via Gamma API
- PnL updater from positions endpoint (`realizedPnl + cashPnl`)

## Environment

Copy root `.env.example` to `.env` and configure:

- `DATABASE_URL`
- `POLL_INTERVAL_SECONDS` (default 60)
- `MIN_NOTIONAL_USD` (default 10000)

Optional:

- `POLYMARKET_DATA_API_BASE_URL`
- `POLYMARKET_GAMMA_API_BASE_URL`
- `INGEST_BATCH_SIZE`
- `INGEST_MAX_BACKFILL_PAGES`
- `REQUEST_RETRIES`

## Setup

1. Start Postgres:
   - `pnpm dev:infra`
2. Apply schema:
   - `pnpm --filter @first-whale/db db:push`
3. Generate Prisma client:
   - `pnpm --filter @first-whale/db db:generate`

## Run

- Live ingestion:
  - `pnpm --filter @first-whale/ingestor dev`
- One-shot backfill:
  - `pnpm --filter @first-whale/ingestor backfill`
- PnL update:
  - `pnpm --filter @first-whale/ingestor update-pnl`
