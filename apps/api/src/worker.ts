import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { prisma } from "@first-whale/db";
import type { NormalizedTrade } from "@first-whale/shared";
import { env } from "./env";
import { polymarketProvider } from "./services";
import { FirstTimeBetDetector } from "./detector";
import { MarketEnrichmentService } from "./market-enrichment";
import { logger } from "./logger";

const BACKFILL_STATE_ID = "polymarket-trades-v1";
const TRADE_PROCESS_CONCURRENCY = 20;

export type Ingestion = {
  queue: Queue;
  worker: Worker;
  schedule: () => Promise<void>;
  connection: Redis;
};

const detector = new FirstTimeBetDetector(prisma, env.WHALE_THRESHOLD_USD);
const enrichment = new MarketEnrichmentService(polymarketProvider, prisma);

let ingestionSingleton: Ingestion | null = null;

async function processTradesWithConcurrency(
  trades: NormalizedTrade[]
): Promise<{ processedCount: number; alertsCreated: number }> {
  let processedCount = 0;
  let alertsCreated = 0;

  for (let i = 0; i < trades.length; i += TRADE_PROCESS_CONCURRENCY) {
    const batch = trades.slice(i, i + TRADE_PROCESS_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (trade) => {
        const enriched = await enrichment.enrichTrade(trade);
        return detector.processTrade(enriched);
      })
    );
    processedCount += batch.length;
    alertsCreated += results.filter((result) => result.alertCreated).length;
  }

  return { processedCount, alertsCreated };
}

async function getOrCreateBackfillState() {
  return prisma.backfillState.upsert({
    where: { id: BACKFILL_STATE_ID },
    update: {},
    create: {
      id: BACKFILL_STATE_ID,
      status: "IDLE",
      nextOffset: 0,
      pageSize: 250,
      maxPagesPerRun: 25
    }
  });
}

async function tryAcquireBackfillLock(): Promise<boolean> {
  const result = await prisma.backfillState.updateMany({
    where: {
      id: BACKFILL_STATE_ID,
      status: {
        not: "RUNNING"
      }
    },
    data: {
      status: "RUNNING",
      lastRunStartedAt: new Date(),
      lastError: null
    }
  });
  return result.count > 0;
}

type OrderFilledEvent = {
  id: string;
  transactionHash: string;
  timestamp: string;
  maker: string;
  taker: string;
  makerAssetId: string;
  takerAssetId: string;
  makerAmountFilled: string;
  takerAmountFilled: string;
};

type MarketData = {
  id: string;
  condition: string;
  outcomeIndex?: string | null;
};

async function fetchOrderFilledEvents(skip: number, first: number): Promise<OrderFilledEvent[]> {
  const query = `
    query OrderFilledEvents($skip: Int!, $first: Int!) {
      orderFilledEvents(
        skip: $skip
        first: $first
        orderBy: timestamp
        orderDirection: desc
      ) {
        id
        transactionHash
        timestamp
        maker
        taker
        makerAssetId
        takerAssetId
        makerAmountFilled
        takerAmountFilled
      }
    }
  `;

  const res = await fetch(env.POLYMARKET_ORDERBOOK_SUBGRAPH_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { skip, first } })
  });
  if (!res.ok) throw new Error(`Subgraph request failed: ${res.status}`);
  const payload = (await res.json()) as {
    data?: { orderFilledEvents?: OrderFilledEvent[] };
    errors?: Array<{ message?: string }>;
  };
  if (payload.errors?.length) {
    throw new Error(payload.errors[0]?.message ?? "Subgraph query failed");
  }
  return payload.data?.orderFilledEvents ?? [];
}

async function fetchMarketDataByAssetIds(assetIds: string[]): Promise<Map<string, MarketData>> {
  if (assetIds.length === 0) return new Map();
  const query = `
    query MarketDataByIds($ids: [ID!]) {
      marketDatas(where: { id_in: $ids }, first: 1000) {
        id
        condition
        outcomeIndex
      }
    }
  `;
  const res = await fetch(env.POLYMARKET_ORDERBOOK_SUBGRAPH_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { ids: assetIds } })
  });
  if (!res.ok) throw new Error(`Subgraph market lookup failed: ${res.status}`);
  const payload = (await res.json()) as {
    data?: { marketDatas?: MarketData[] };
    errors?: Array<{ message?: string }>;
  };
  if (payload.errors?.length) {
    throw new Error(payload.errors[0]?.message ?? "Subgraph market query failed");
  }
  const map = new Map<string, MarketData>();
  for (const md of payload.data?.marketDatas ?? []) map.set(md.id, md);
  return map;
}

function fromSixDecimals(raw: string): number {
  return Number(raw) / 1_000_000;
}

function buildNormalizedTradesFromOrderFill(event: OrderFilledEvent, marketByAsset: Map<string, MarketData>): NormalizedTrade[] {
  const makerMarket = marketByAsset.get(event.makerAssetId);
  const takerMarket = marketByAsset.get(event.takerAssetId);
  const makerAmount = fromSixDecimals(event.makerAmountFilled);
  const takerAmount = fromSixDecimals(event.takerAmountFilled);
  const timestamp = new Date(Number(event.timestamp) * 1000);
  const trades: NormalizedTrade[] = [];

  if (makerMarket && makerAmount > 0) {
    const price = takerAmount > 0 ? takerAmount / makerAmount : 0;
    trades.push({
      walletAddress: event.maker.toLowerCase(),
      conditionId: makerMarket.condition,
      timestamp,
      side: "SELL",
      outcome: makerMarket.outcomeIndex ?? null,
      price: price.toFixed(10),
      size: makerAmount.toFixed(10),
      notional: (makerAmount * price).toFixed(10),
      transactionHash: event.transactionHash,
      marketSlug: null,
      marketTitle: null,
      raw: { source: "goldsky-subgraph", event }
    });
  }

  if (makerMarket && makerAmount > 0) {
    const price = takerAmount > 0 ? takerAmount / makerAmount : 0;
    trades.push({
      walletAddress: event.taker.toLowerCase(),
      conditionId: makerMarket.condition,
      timestamp,
      side: "BUY",
      outcome: makerMarket.outcomeIndex ?? null,
      price: price.toFixed(10),
      size: makerAmount.toFixed(10),
      notional: (makerAmount * price).toFixed(10),
      transactionHash: event.transactionHash,
      marketSlug: null,
      marketTitle: null,
      raw: { source: "goldsky-subgraph", event }
    });
  } else if (takerMarket && takerAmount > 0) {
    const price = makerAmount > 0 ? makerAmount / takerAmount : 0;
    trades.push({
      walletAddress: event.maker.toLowerCase(),
      conditionId: takerMarket.condition,
      timestamp,
      side: "BUY",
      outcome: takerMarket.outcomeIndex ?? null,
      price: price.toFixed(10),
      size: takerAmount.toFixed(10),
      notional: (takerAmount * price).toFixed(10),
      transactionHash: event.transactionHash,
      marketSlug: null,
      marketTitle: null,
      raw: { source: "goldsky-subgraph", event }
    });
    trades.push({
      walletAddress: event.taker.toLowerCase(),
      conditionId: takerMarket.condition,
      timestamp,
      side: "SELL",
      outcome: takerMarket.outcomeIndex ?? null,
      price: price.toFixed(10),
      size: takerAmount.toFixed(10),
      notional: (takerAmount * price).toFixed(10),
      transactionHash: event.transactionHash,
      marketSlug: null,
      marketTitle: null,
      raw: { source: "goldsky-subgraph", event }
    });
  }
  return trades;
}

/**
 * Tries to connect to Redis and start the BullMQ worker + queue.
 * Returns `null` if Redis is unavailable (API still runs; ingestion disabled).
 */
export async function startIngestion(): Promise<Ingestion | null> {
  if (ingestionSingleton) return ingestionSingleton;

  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    lazyConnect: true,
    connectTimeout: 5_000,
    enableOfflineQueue: false,
    // Stop infinite reconnect / log spam if Redis is down
    retryStrategy: (times) => (times < 2 ? 500 : null)
  });

  connection.on("error", () => {
    // ioredis emits after failed connect; avoid unhandled rejection noise
  });
  try {
    await connection.connect();
  } catch (err) {
    try {
      connection.disconnect();
    } catch {
      /* ignore */
    }
    logger.warn(
      { err },
      "Redis not reachable. Start with `pnpm dev:infra` (Docker) or a local Redis. Ingestion queue disabled."
    );
    return null;
  }

  const queue = new Queue("trade-ingestion", { connection });

  const worker = new Worker(
    "trade-ingestion",
    async (job) => {
      let alertsCreated = 0;
      try {
        let tradesFetched = 0;
        let cursor: string | undefined = undefined;
        if (job.name === "backfill-trades") {
          const state = await getOrCreateBackfillState();
          if (state.completedAt) {
            return { tradesFetched: 0, alertsCreated: 0 };
          }

          const lockAcquired = await tryAcquireBackfillLock();
          if (!lockAcquired) {
            return { tradesFetched: 0, alertsCreated: 0 };
          }

          const pageSize = state?.pageSize ?? 100;
          const maxPages = state?.maxPagesPerRun ?? 10;
          let offset = state?.nextOffset ?? 0;
          let oldestSeen = state?.oldestTradeSeenAt;
          let newestSeen = state?.latestTradeSeenAt;
          let completed = false;

          for (let page = 0; page < maxPages; page += 1) {
            let events: OrderFilledEvent[] = [];
            try {
              events = await fetchOrderFilledEvents(offset, pageSize);
            } catch (error) {
              if (error instanceof Error && (error.message.includes("400") || error.message.includes("must be less than"))) {
                completed = true;
                break;
              }
              await prisma.backfillState.update({
                where: { id: BACKFILL_STATE_ID },
                data: {
                  status: "RETRY_PENDING",
                  retryCount: { increment: 1 },
                  lastError: error instanceof Error ? error.message : "Unknown backfill error",
                  lastRunFinishedAt: new Date()
                }
              });
              throw error;
            }
            if (events.length === 0) {
              completed = true;
              break;
            }

            const assetIds = Array.from(new Set(events.flatMap((event) => [event.makerAssetId, event.takerAssetId])));
            const marketByAsset = await fetchMarketDataByAssetIds(assetIds);
            const candidateTrades: NormalizedTrade[] = [];

            for (const event of events) {
              const normalizedTrades = buildNormalizedTradesFromOrderFill(event, marketByAsset);
              candidateTrades.push(...normalizedTrades.filter((trade) => detector.shouldProcessTrade(trade)));
            }

            if (candidateTrades.length > 0) {
              const pageOldest = candidateTrades.reduce((min, trade) => (trade.timestamp < min ? trade.timestamp : min), candidateTrades[0].timestamp);
              const pageNewest = candidateTrades.reduce((max, trade) => (trade.timestamp > max ? trade.timestamp : max), candidateTrades[0].timestamp);
              oldestSeen = !oldestSeen || pageOldest < oldestSeen ? pageOldest : oldestSeen;
              newestSeen = !newestSeen || pageNewest > newestSeen ? pageNewest : newestSeen;

              const pageResult = await processTradesWithConcurrency(candidateTrades);
              tradesFetched += pageResult.processedCount;
              alertsCreated += pageResult.alertsCreated;
            }

            offset += pageSize;
            if (events.length < pageSize) {
              completed = true;
              break;
            }
          }

          await prisma.backfillState.update({
            where: { id: BACKFILL_STATE_ID },
            data: {
              status: completed ? "COMPLETED" : "IDLE",
              nextOffset: offset,
              oldestTradeSeenAt: oldestSeen ?? undefined,
              latestTradeSeenAt: newestSeen ?? undefined,
              retryCount: completed ? 0 : (state?.retryCount ?? 0),
              lastRunFinishedAt: new Date(),
              completedAt: completed ? new Date() : null
            }
          });
        } else {
          const maxPages = 1;
          for (let page = 0; page < maxPages; page += 1) {
            const response: {
              trades: Array<Awaited<ReturnType<typeof polymarketProvider.fetchRecentTrades>>["trades"][number]>;
              nextCursor?: string;
            } = await polymarketProvider.fetchRecentTrades({ limit: 100, cursor });
            const { trades, nextCursor } = response;
            const candidateTrades = trades.filter((trade) => detector.shouldProcessTrade(trade));
            if (candidateTrades.length > 0) {
              const pageResult = await processTradesWithConcurrency(candidateTrades);
              tradesFetched += pageResult.processedCount;
              alertsCreated += pageResult.alertsCreated;
            }
            if (!nextCursor || trades.length === 0) break;
            cursor = nextCursor;
          }
        }
        logger.info({ tradesFetched, alertsCreated, job: job.name }, "ingestion run completed");
        return { tradesFetched, alertsCreated };
      } catch (error) {
        if (job.name === "backfill-trades") {
          await prisma.backfillState.update({
            where: { id: BACKFILL_STATE_ID },
            data: {
              status: "RETRY_PENDING",
              retryCount: { increment: 1 },
              lastError: error instanceof Error ? error.message : "Unknown backfill error",
              lastRunFinishedAt: new Date()
            }
          });
        }
        logger.error({ err: error }, "ingestion run failed");
        throw error;
      }
    },
    {
      connection,
      concurrency: 1
    }
  );

  async function scheduleIngestionJob(): Promise<void> {
    const repeatableJobs = await queue.getRepeatableJobs();
    for (const job of repeatableJobs) {
      if (job.name === "backfill-trades" && job.id !== "auto-backfill-trades") {
        await queue.removeRepeatableByKey(job.key);
      }
    }

    await queue.add(
      "fetch-trades",
      {},
      {
        removeOnComplete: 100,
        removeOnFail: 100,
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 1000
        },
        repeat: {
          every: env.INGESTION_INTERVAL_SECONDS * 1000
        }
      }
    );

    if (env.BACKFILL_AUTO_ENABLED) {
      await queue.add(
        "backfill-trades",
        {},
        {
          jobId: "auto-backfill-trades",
          removeOnComplete: 100,
          removeOnFail: 100,
          attempts: 5,
          backoff: {
            type: "exponential",
            delay: 2000
          },
          repeat: {
            every: env.BACKFILL_INTERVAL_SECONDS * 1000
          }
        }
      );
    }
  }

  ingestionSingleton = { queue, worker, connection, schedule: scheduleIngestionJob };
  return ingestionSingleton;
}

export function getIngestion(): Ingestion | null {
  return ingestionSingleton;
}

export async function getBackfillState() {
  return getOrCreateBackfillState();
}

export async function getBackfillProgress() {
  const state = await getOrCreateBackfillState();
  const [tradeAgg, walletCount] = await Promise.all([
    prisma.trade.aggregate({
      _count: { _all: true },
      _min: { timestamp: true },
      _max: { timestamp: true }
    }),
    prisma.wallet.count()
  ]);

  return {
    state,
    dataCoverage: {
      totalTrades: tradeAgg._count._all,
      walletsSeen: walletCount,
      oldestTrade: tradeAgg._min.timestamp,
      newestTrade: tradeAgg._max.timestamp
    }
  };
}
