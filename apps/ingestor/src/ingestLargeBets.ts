import { config } from "dotenv";
import pino from "pino";
import { Prisma } from "@prisma/client";
import { resolve } from "path";
import { envSchema, type AppEnv, type PolymarketTrade } from "./types";
import { createDbClient } from "./db";
import { PolymarketClient } from "./polymarketClient";

config({ path: resolve(__dirname, "../../../.env"), override: true });

const logger = pino({ name: "large-bet-ingestor" });

type NormalizedTrade = ReturnType<typeof normalizeTrade>;

function toNumber(value: string | number | undefined | null): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? num : 0;
}

function toDate(value: string | number): Date {
  if (typeof value === "number") return new Date(value * 1000);
  const maybeNum = Number(value);
  if (Number.isFinite(maybeNum)) return new Date(maybeNum * 1000);
  return new Date(value);
}

function normalizeTrade(raw: PolymarketTrade) {
  const price = toNumber(raw.price);
  const size = toNumber(raw.size);
  return {
    walletAddress: (raw.proxyWallet ?? raw.user ?? "").toLowerCase(),
    conditionId: raw.conditionId,
    marketTitle: raw.marketTitle ?? raw.title ?? null,
    marketSlug: raw.marketSlug ?? raw.slug ?? null,
    sideOutcome: `${(raw.side ?? "UNKNOWN").toUpperCase()} / ${raw.outcome ?? "N/A"}`,
    side: (raw.side ?? "UNKNOWN").toUpperCase(),
    outcome: raw.outcome ?? null,
    price,
    size,
    notional: size * price,
    tradeTimestamp: toDate(raw.timestamp),
    transactionHash: raw.transactionHash ?? null,
    sourceTradeId: raw.id != null ? String(raw.id) : null,
    rawTrade: raw as unknown as Prisma.JsonObject
  };
}

function topLargest(values: number[], limit: number): number[] {
  return [...values].sort((a, b) => b - a).slice(0, limit);
}

function logBatchDiagnostics(args: {
  offset: number | null;
  limit: number;
  trades: PolymarketTrade[];
  sampleBudgetLeft: number;
}): { sampled: number; maxCalculatedNotional: number } {
  const { offset, limit, trades, sampleBudgetLeft } = args;
  const notionals = trades.map((trade) => toNumber(trade.size) * toNumber(trade.price));
  const sizes = trades.map((trade) => toNumber(trade.size));
  const prices = trades.map((trade) => toNumber(trade.price));

  logger.info(
    {
      offset,
      limit,
      tradesReturned: trades.length,
      maxSize: sizes.length ? Math.max(...sizes) : 0,
      maxPrice: prices.length ? Math.max(...prices) : 0,
      maxCalculatedNotional: notionals.length ? Math.max(...notionals) : 0,
      top10LargestCalculatedNotionals: topLargest(notionals, 10)
    },
    "batch aggregate diagnostics"
  );

  const sampleCount = Math.min(sampleBudgetLeft, trades.length);
  for (let i = 0; i < sampleCount; i += 1) {
    const trade = trades[i];
    logger.info(
      {
        sampleIndex: i,
        proxyWallet: trade.proxyWallet ?? trade.user ?? null,
        conditionId: trade.conditionId,
        title: trade.title ?? trade.marketTitle ?? null,
        side: trade.side ?? null,
        outcome: trade.outcome ?? null,
        size: trade.size,
        price: trade.price,
        timestamp: trade.timestamp,
        calculatedNotional: toNumber(trade.size) * toNumber(trade.price),
        rawTrade: trade
      },
      "raw trade sample diagnostics"
    );
  }

  if (trades.length > 0) {
    const first = trades[0] as Record<string, unknown>;
    logger.info(
      {
        offset,
        limit,
        firstTradeKeys: Object.keys(first),
        usesExpectedFields: {
          proxyWallet: "proxyWallet" in first,
          conditionId: "conditionId" in first,
          title: "title" in first,
          side: "side" in first,
          outcome: "outcome" in first,
          size: "size" in first,
          price: "price" in first,
          timestamp: "timestamp" in first
        }
      },
      "trade field-name validation diagnostics"
    );
  }

  return {
    sampled: sampleCount,
    maxCalculatedNotional: notionals.length ? Math.max(...notionals) : 0
  };
}

async function upsertMarketFromGamma(
  db: ReturnType<typeof createDbClient>,
  client: PolymarketClient,
  conditionId: string,
  fallback: { title: string | null; slug: string | null; outcome: string | null }
): Promise<void> {
  const marketBySlug = fallback.slug ? await client.fetchMarketBySlug(fallback.slug) : null;
  const market = marketBySlug ?? (await client.fetchMarketByConditionId(conditionId));
  const title = market?.title ?? fallback.title ?? "Unknown market";
  const slug = market?.slug ?? fallback.slug;
  const outcomes = Array.isArray(market?.outcomes) ? market?.outcomes : fallback.outcome ? [fallback.outcome] : [];

  await db.market.upsert({
    where: { conditionId },
    update: {
      title,
      marketSlug: slug ?? undefined,
      outcomes: outcomes as Prisma.JsonArray,
      resolved: market?.resolved ?? false,
      winningOutcome: market?.winningOutcome ?? undefined
    },
    create: {
      conditionId,
      title,
      marketSlug: slug,
      outcomes: outcomes as Prisma.JsonArray,
      resolved: market?.resolved ?? false,
      winningOutcome: market?.winningOutcome ?? null
    }
  });
}

type WalletFirstInfo = { earliest: Date; confidentlyComplete: boolean };

async function resolveWalletFirstTradeInfo(
  client: PolymarketClient,
  env: AppEnv,
  walletAddress: string,
  cache: Map<string, WalletFirstInfo | null>
): Promise<WalletFirstInfo | null> {
  if (cache.has(walletAddress)) return cache.get(walletAddress) ?? null;

  let offset = 0;
  let earliest: Date | null = null;
  let confidentlyComplete = false;
  for (let page = 0; page < env.INGEST_MAX_BACKFILL_PAGES; page += 1) {
    let rows: PolymarketTrade[] = [];
    try {
      rows = (await client.fetchTradesPage({
        limit: env.INGEST_BATCH_SIZE,
        offset
      })).trades.filter(
        (t) => (t.proxyWallet ?? t.user ?? "").toLowerCase() === walletAddress
      );
    } catch {
      break;
    }

    if (rows.length === 0) {
      confidentlyComplete = true;
      break;
    }
    for (const row of rows) {
      const ts = toDate(row.timestamp);
      if (earliest == null || ts.getTime() < earliest.getTime()) {
        earliest = ts;
      }
    }
    if (rows.length < env.INGEST_BATCH_SIZE) {
      confidentlyComplete = true;
      break;
    }
    offset += env.INGEST_BATCH_SIZE;
  }

  const value = earliest == null ? null : { earliest, confidentlyComplete };
  cache.set(walletAddress, value);
  return value;
}

async function insertLargeBet(args: {
  db: ReturnType<typeof createDbClient>;
  client: PolymarketClient;
  env: AppEnv;
  trade: NormalizedTrade;
  firstTradeCache: Map<string, WalletFirstInfo | null>;
}): Promise<boolean> {
  const { db, client, env, trade, firstTradeCache } = args;
  if (!trade.walletAddress || !trade.conditionId || trade.notional < env.MIN_NOTIONAL_USD) return false;

  const existing = await db.largeBet.findFirst({
    where: {
      walletAddress: trade.walletAddress,
      conditionId: trade.conditionId,
      tradeTimestamp: trade.tradeTimestamp,
      transactionHash: trade.transactionHash
    }
  });
  if (existing) return false;

  await upsertMarketFromGamma(db, client, trade.conditionId, {
    title: trade.marketTitle,
    slug: trade.marketSlug,
    outcome: trade.outcome
  });

  const firstInfo = await resolveWalletFirstTradeInfo(client, env, trade.walletAddress, firstTradeCache);
  const isFirstBet =
    firstInfo == null
      ? null
      : firstInfo.confidentlyComplete
        ? firstInfo.earliest.getTime() === trade.tradeTimestamp.getTime()
        : null;

  await db.walletProfile.upsert({
    where: { walletAddress: trade.walletAddress },
    update: {
      firstTradeAt:
        isFirstBet === true
          ? trade.tradeTimestamp
          : undefined
    },
    create: {
      walletAddress: trade.walletAddress,
      firstTradeAt: trade.tradeTimestamp
    }
  });

  await db.largeBet.create({
    data: {
      walletAddress: trade.walletAddress,
      conditionId: trade.conditionId,
      marketTitle: trade.marketTitle ?? "Unknown market",
      sideOutcome: trade.sideOutcome,
      tradePrice: trade.price,
      tradeSize: trade.size,
      notional: trade.notional,
      tradeTimestamp: trade.tradeTimestamp,
      isFirstBet,
      rawTrade: trade.rawTrade,
      sourceTradeId: trade.sourceTradeId,
      transactionHash: trade.transactionHash
    }
  });
  return true;
}

async function backfillMarkets(env: AppEnv): Promise<void> {
  const db = createDbClient(env);
  const client = new PolymarketClient(env);
  const limit = 200;
  let totalMarkets = 0;
  let queued = 0;

  for (let page = 0; page < env.INGEST_MAX_BACKFILL_PAGES; page += 1) {
    const offset = page * limit;
    const markets = await client.fetchClosedMarketsPage({ limit, offset });
    totalMarkets += markets.length;
    if (markets.length === 0) break;

    for (const market of markets) {
      if (!market.conditionId) continue;
      await db.market.upsert({
        where: { conditionId: market.conditionId },
        update: {
          title: market.question ?? "Unknown market",
          marketSlug: market.slug ?? undefined,
          resolved: Boolean(market.resolved ?? market.closed ?? false)
        },
        create: {
          conditionId: market.conditionId,
          title: market.question ?? "Unknown market",
          marketSlug: market.slug ?? null,
          outcomes: [],
          resolved: Boolean(market.resolved ?? market.closed ?? false)
        }
      });
      await db.marketBackfillStatus.upsert({
        where: { conditionId: market.conditionId },
        update: {
          marketTitle: market.question ?? "Unknown market",
          marketSlug: market.slug ?? undefined,
          closed: Boolean(market.closed ?? market.resolved ?? false),
          volume: market.volume == null ? undefined : toNumber(market.volume),
          status: "pending",
          errorMessage: null
        },
        create: {
          conditionId: market.conditionId,
          marketTitle: market.question ?? "Unknown market",
          marketSlug: market.slug ?? null,
          closed: Boolean(market.closed ?? market.resolved ?? false),
          volume: market.volume == null ? null : toNumber(market.volume),
          status: "pending"
        }
      });
      queued += 1;
    }
    if (markets.length < limit) break;
  }

  logger.info({ totalMarketsFetched: totalMarkets, conditionIdsQueued: queued }, "closed markets backfill queue prepared");
}

async function backfillLargeBets(env: AppEnv, diagnosticsOnly = false): Promise<void> {
  const db = createDbClient(env);
  const client = new PolymarketClient(env);
  const firstTradeCache = new Map<string, WalletFirstInfo | null>();
  const statuses = await db.marketBackfillStatus.findMany({
    where: { status: { in: ["pending", "failed"] } },
    orderBy: [{ volume: "desc" }, { updatedAt: "asc" }]
  });

  let sampledLeft = 25;
  let totalGE100 = 0;
  let totalGE1000 = 0;
  let totalGE10000 = 0;
  const largestTrades: Array<{ conditionId: string; notional: number; wallet: string; timestamp: Date }> = [];

  for (const status of statuses) {
    let savedForMarket = 0;
    let fetchedForMarket = 0;
    let maxNotionalForMarket = 0;
    await db.marketBackfillStatus.update({
      where: { conditionId: status.conditionId },
      data: { status: "running", errorMessage: null }
    });

    try {
      let offset = status.lastOffset ?? 0;
      for (let page = 0; page < env.INGEST_MAX_BACKFILL_PAGES; page += 1) {
        let trades: PolymarketTrade[] = [];
        try {
          trades = (await client.fetchTradesByConditionPage({
            conditionId: status.conditionId,
            limit: env.INGEST_BATCH_SIZE,
            offset
          })).trades;
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (message.includes("HTTP 400")) {
            logger.info(
              { conditionId: status.conditionId, offset, limit: env.INGEST_BATCH_SIZE },
              "condition pagination boundary reached"
            );
            break;
          }
          throw error;
        }

        fetchedForMarket += trades.length;
        const diagnostics = logBatchDiagnostics({
          offset,
          limit: env.INGEST_BATCH_SIZE,
          trades,
          sampleBudgetLeft: sampledLeft
        });
        sampledLeft -= diagnostics.sampled;

        for (const raw of trades) {
          const normalized = normalizeTrade(raw);
          maxNotionalForMarket = Math.max(maxNotionalForMarket, normalized.notional);
          if (normalized.notional >= 100) totalGE100 += 1;
          if (normalized.notional >= 1000) totalGE1000 += 1;
          if (normalized.notional >= 10000) {
            totalGE10000 += 1;
            largestTrades.push({
              conditionId: normalized.conditionId,
              notional: normalized.notional,
              wallet: normalized.walletAddress,
              timestamp: normalized.tradeTimestamp
            });
          }

          if (diagnosticsOnly) continue;
          if (await insertLargeBet({ db, client, env, trade: normalized, firstTradeCache })) {
            savedForMarket += 1;
          }
        }

        offset += env.INGEST_BATCH_SIZE;
        await db.marketBackfillStatus.update({
          where: { conditionId: status.conditionId },
          data: { lastOffset: offset }
        });
        if (trades.length < env.INGEST_BATCH_SIZE) {
          logger.info(
            { conditionId: status.conditionId, fetched: trades.length, limit: env.INGEST_BATCH_SIZE },
            "condition reached natural end"
          );
          break;
        }
      }

      await db.marketBackfillStatus.update({
        where: { conditionId: status.conditionId },
        data: { status: "completed" }
      });
      logger.info(
        {
          conditionId: status.conditionId,
          marketTitle: status.marketTitle,
          fetchedForMarket,
          savedForMarket,
          maxNotionalForMarket
        },
        "market backfill completed"
      );
    } catch (error) {
      await db.marketBackfillStatus.update({
        where: { conditionId: status.conditionId },
        data: {
          status: "failed",
          errorMessage: error instanceof Error ? error.message : "unknown error"
        }
      });
      logger.error({ err: error, conditionId: status.conditionId }, "market backfill failed");
    }
  }

  logger.info(
    {
      totalsByThreshold: { "100": totalGE100, "1000": totalGE1000, "10000": totalGE10000 },
      top20LargestTrades: topLargest(largestTrades.map((t) => t.notional), 20),
      diagnosticsOnly
    },
    "large bet backfill diagnostics summary"
  );
}

async function runLiveGlobal(env: AppEnv): Promise<void> {
  const db = createDbClient(env);
  const client = new PolymarketClient(env);
  const firstTradeCache = new Map<string, WalletFirstInfo | null>();
  let offset = 0;
  while (true) {
    try {
      const page = await client.fetchTradesPage({ limit: env.INGEST_BATCH_SIZE, offset });
      let saved = 0;
      for (const raw of page.trades) {
        const normalized = normalizeTrade(raw);
        if (await insertLargeBet({ db, client, env, trade: normalized, firstTradeCache })) {
          saved += 1;
        }
      }
      logger.info({ fetched: page.trades.length, saved, offset }, "live global poll batch completed");
      offset += env.INGEST_BATCH_SIZE;
      if (page.trades.length < env.INGEST_BATCH_SIZE) {
        offset = 0;
      }
    } catch (error) {
      logger.error({ err: error }, "live global poll failed");
    }
    await new Promise((resolve) => setTimeout(resolve, env.POLL_INTERVAL_SECONDS * 1000));
  }
}

export async function runIngestion(
  mode: "backfill:markets" | "backfill:large-bets" | "live",
  options?: { diagnose?: boolean }
): Promise<void> {
  const env = envSchema.parse(process.env);
  if (mode === "backfill:markets") {
    await backfillMarkets(env);
    return;
  }
  if (mode === "backfill:large-bets") {
    await backfillLargeBets(env, options?.diagnose ?? false);
    return;
  }
  await runLiveGlobal(env);
}

if (require.main === module) {
  const modeArg = process.argv.find((arg) => arg.startsWith("--mode="));
  const rawMode = modeArg?.split("=")[1] ?? "live";
  const mode = rawMode === "backfill:markets" || rawMode === "backfill:large-bets" ? rawMode : "live";
  const diagnose = process.argv.includes("--diagnose");
  runIngestion(mode, { diagnose }).catch((error) => {
    logger.error({ err: error }, "ingestion failed");
    process.exit(1);
  });
}
