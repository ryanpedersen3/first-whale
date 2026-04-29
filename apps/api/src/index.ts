import "express-async-errors";
import express from "express";
import pinoHttp from "pino-http";
import cors from "cors";
import type { Prisma } from "@prisma/client";
import { computeResolvedTradePnl, parseNumberLoose } from "@first-whale/shared";
import { prisma } from "@first-whale/db";
import { env } from "./env";
import { logger } from "./logger";
import { AlertService } from "./alert-service";
import { getBackfillProgress, getBackfillState, getIngestion, startIngestion } from "./worker";
import { simpleRateLimit } from "./rate-limit";
import { registerChatRoutes } from "./chat";
import { categorizeMarketTitle, matchesCategory, parseCategory } from "./marketCategory";

const app = express();
const alertService = new AlertService(prisma);

app.use(express.json({ limit: "512kb" }));
app.use(cors());
app.use(simpleRateLimit);
app.use(
  pinoHttp({
    logger
  })
);

registerChatRoutes(app, env);

app.get("/api/health", async (_req, res) => {
  let dbOk = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbOk = true;
  } catch (err) {
    logger.error({ err }, "db health check failed");
  }
  const ingestion = getIngestion();
  const workerState = ingestion ? await ingestion.worker.isRunning() : false;
  res.json({
    status: "ok",
    db: dbOk,
    redisWorkerRunning: workerState,
    ingestionEnabled: Boolean(ingestion)
  });
});

app.get("/api/alerts", async (req, res) => {
  const q = req.query ?? {};
  const page = Math.max(1, Number(q.page ?? 1) || 1);
  const pageSize = Math.min(500, Math.max(1, Number(q.pageSize ?? 25) || 25));
  const minNotional = req.query.minNotional ? Number(req.query.minNotional) : undefined;
  const market = req.query.market ? String(req.query.market) : undefined;
  const side = req.query.side ? String(req.query.side) : undefined;
  const fromDate = req.query.fromDate ? new Date(String(req.query.fromDate)) : undefined;
  const toDate = req.query.toDate ? new Date(String(req.query.toDate)) : undefined;
  const statusRaw = req.query.status ? String(req.query.status).toUpperCase() : undefined;
  const status =
    statusRaw === "ACTIVE" || statusRaw === "INVALIDATED" || statusRaw === "ALL" ? statusRaw : undefined;
  const sortByRaw = req.query.sortBy ? String(req.query.sortBy).toLowerCase() : undefined;
  const sortBy =
    sortByRaw === "detectedat" ? "detectedAt" : sortByRaw === "notional" ? "notional" : sortByRaw === "timestamp" ? "timestamp" : undefined;
  const sortOrderRaw = req.query.sortOrder ? String(req.query.sortOrder).toLowerCase() : undefined;
  const sortOrder = sortOrderRaw === "asc" || sortOrderRaw === "desc" ? sortOrderRaw : undefined;

  const alerts = await alertService.listAlerts({
    page,
    pageSize,
    minNotional,
    market,
    side,
    fromDate,
    toDate,
    status: status as "ACTIVE" | "INVALIDATED" | "ALL" | undefined,
    sortBy,
    sortOrder
  });
  res.json({ data: alerts, page, pageSize });
});

app.get("/api/wallets/:address", async (req, res) => {
  const address = req.params.address;
  const wallet = await prisma.walletProfile.findUnique({
    where: { walletAddress: address.toLowerCase() },
    include: {
      largeBets: {
        orderBy: { tradeTimestamp: "asc" },
        include: { market: true }
      }
    }
  });
  if (!wallet) {
    res.status(404).json({ message: "Wallet not found" });
    return;
  }
  const trades = wallet.largeBets.map((bet) => {
    const raw = (bet.rawTrade ?? {}) as Record<string, unknown>;
    const side = typeof raw.side === "string" ? raw.side : undefined;
    const outcome = typeof raw.outcome === "string" ? raw.outcome : undefined;
    const size = typeof raw.size === "number" || typeof raw.size === "string" ? raw.size : bet.tradeSize.toString();
    const price =
      typeof raw.price === "number" || typeof raw.price === "string" ? raw.price : bet.tradePrice.toString();
    return {
      id: bet.id,
      walletAddress: bet.walletAddress,
      conditionId: bet.conditionId,
      marketTitle: bet.marketTitle,
      marketSlug: bet.market.marketSlug,
      marketResolved: bet.market.resolved,
      winningOutcome: bet.market.winningOutcome,
      pnl: bet.pnl != null ? bet.pnl.toString() : null,
      percentReturn: bet.percentReturn != null ? bet.percentReturn.toString() : null,
      side,
      outcome,
      size,
      price,
      notional: bet.notional.toString(),
      timestamp: bet.tradeTimestamp.toISOString(),
      transactionHash: bet.transactionHash,
      isFirstBet: bet.isFirstBet
    };
  });
  const firstTrade = trades[0] ?? null;
  res.json({
    address: wallet.walletAddress,
    firstTradeAt: wallet.firstTradeAt.toISOString(),
    firstTrade,
    trades
  });
});

app.get("/api/trades", async (req, res) => {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const pageSize = Math.min(500, Math.max(1, Number(req.query.pageSize ?? 50) || 50));
  const walletAddress = req.query.walletAddress ? String(req.query.walletAddress).toLowerCase() : undefined;
  const conditionId = req.query.conditionId ? String(req.query.conditionId) : undefined;
  const minNotional = req.query.minNotional ? Number(req.query.minNotional) : undefined;
  const maxNotional = req.query.maxNotional ? Number(req.query.maxNotional) : undefined;
  const fromDate = req.query.fromDate ? new Date(String(req.query.fromDate)) : undefined;
  const toDate = req.query.toDate ? new Date(String(req.query.toDate)) : undefined;
  const statusRaw = req.query.status ? String(req.query.status).toUpperCase() : undefined;
  const status =
    statusRaw === "ACTIVE" || statusRaw === "RESOLVED" || statusRaw === "ALL" ? statusRaw : undefined;
  const sortByRaw = req.query.sortBy ? String(req.query.sortBy).toLowerCase() : "timestamp";
  const sortOrderRaw = req.query.sortOrder ? String(req.query.sortOrder).toLowerCase() : "desc";
  const sortOrder = sortOrderRaw === "asc" ? "asc" : "desc";

  const firstBetRaw = req.query.firstBet ? String(req.query.firstBet).toLowerCase() : "";
  const category = parseCategory(req.query.category);
  const firstBetWhere =
    firstBetRaw === "all"
      ? {}
      : firstBetRaw === "yes" || firstBetRaw === "true" || firstBetRaw === "1"
        ? ({ isFirstBet: true } as const)
        : firstBetRaw === "no" || firstBetRaw === "false" || firstBetRaw === "0"
          ? ({ isFirstBet: false } as const)
          : firstBetRaw === "unset" || firstBetRaw === "unknown" || firstBetRaw === "null"
            ? ({ isFirstBet: null } as const)
            : {};

  const where = {
    ...(walletAddress ? { walletAddress } : {}),
    ...(conditionId ? { conditionId } : {}),
    ...firstBetWhere,
    ...(minNotional || maxNotional
      ? {
          notional: {
            ...(minNotional ? { gte: minNotional } : {}),
            ...(maxNotional ? { lte: maxNotional } : {})
          }
        }
      : {}),
    ...(fromDate || toDate
      ? {
          tradeTimestamp: {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {})
          }
        }
      : {}),
    ...(status === "ACTIVE"
      ? { market: { resolved: false } }
      : status === "RESOLVED"
        ? { market: { resolved: true } }
        : {})
  };

  const orderBy: Prisma.LargeBetOrderByWithRelationInput =
    sortByRaw === "notional"
      ? { notional: sortOrder }
      : sortByRaw === "createdat"
        ? { createdAt: sortOrder }
        : { tradeTimestamp: sortOrder };

  const baseRows = await prisma.largeBet.findMany({
      where,
      orderBy,
      include: { market: true }
    });

  const categoryRows = baseRows.filter((row) => matchesCategory(row.marketTitle, category));
  const total = categoryRows.length;
  const rows = categoryRows.slice((page - 1) * pageSize, page * pageSize);

  const data = rows
    .map((row) => {
      const raw = (row.rawTrade ?? {}) as Record<string, unknown>;
      const side = typeof raw.side === "string" ? raw.side : undefined;
      const outcome = typeof raw.outcome === "string" ? raw.outcome : undefined;
      if (side && (side.toUpperCase() === "BUY" || side.toUpperCase() === "SELL") && req.query.side) {
        if (side.toUpperCase() !== String(req.query.side).toUpperCase()) return null;
      }
      return {
        id: row.id,
        walletAddress: row.walletAddress,
        conditionId: row.conditionId,
        marketTitle: row.marketTitle,
        marketSlug: row.market.marketSlug,
        category: categorizeMarketTitle(row.marketTitle),
        marketResolved: row.market.resolved,
        winningOutcome: row.market.winningOutcome,
        pnl: row.pnl != null ? row.pnl.toString() : null,
        percentReturn: row.percentReturn != null ? row.percentReturn.toString() : null,
        side,
        outcome,
        size:
          typeof raw.size === "number" || typeof raw.size === "string" ? raw.size : row.tradeSize.toString(),
        price:
          typeof raw.price === "number" || typeof raw.price === "string" ? raw.price : row.tradePrice.toString(),
        notional: row.notional.toString(),
        timestamp: row.tradeTimestamp.toISOString(),
        transactionHash: row.transactionHash,
        isFirstBet: row.isFirstBet
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const includeSummary = req.query.summary === "1" || req.query.summary === "true";
  let summary:
    | {
        tradeCount: number;
        combinedPnl: number | null;
        combinedReturnPct: number | null;
        largestNotional: string;
      }
    | undefined;

  if (includeSummary) {
    const summaryRows = categoryRows;

    let tradeCount = 0;
    let sumPnl = 0;
    let sumNotionalWithPnl = 0;
    let tradesWithPnl = 0;
    let maxNotional = 0;

    for (const row of summaryRows) {
      const raw = (row.rawTrade ?? {}) as Record<string, unknown>;
      const side = typeof raw.side === "string" ? raw.side : undefined;
      const outcome = typeof raw.outcome === "string" ? raw.outcome : undefined;
      if (side && (side.toUpperCase() === "BUY" || side.toUpperCase() === "SELL") && req.query.side) {
        if (side.toUpperCase() !== String(req.query.side).toUpperCase()) continue;
      }
      tradeCount += 1;
      const n = parseNumberLoose(row.notional.toString());
      if (n != null && n > maxNotional) maxNotional = n;

      const size =
        typeof raw.size === "number" || typeof raw.size === "string" ? raw.size : row.tradeSize.toString();
      const trade = {
        side,
        outcome,
        notional: row.notional.toString(),
        size
      };
      const won =
        typeof row.market.winningOutcome === "string" && row.market.winningOutcome.trim().length > 0
          ? row.market.winningOutcome.trim()
          : undefined;
      const pnl = computeResolvedTradePnl(trade, won);
      if (pnl !== null) {
        sumPnl += pnl;
        tradesWithPnl += 1;
        if (n != null && n > 0) sumNotionalWithPnl += n;
      }
    }

    const combinedPnl = tradesWithPnl > 0 ? sumPnl : null;
    const combinedReturnPct =
      combinedPnl !== null && sumNotionalWithPnl > 0 ? (sumPnl / sumNotionalWithPnl) * 100 : null;

    summary = {
      tradeCount,
      combinedPnl,
      combinedReturnPct,
      largestNotional: maxNotional > 0 ? String(maxNotional) : "0"
    };
  }

  res.json({ data, page, pageSize, total, ...(summary ? { summary } : {}) });
});

app.post("/api/admin/ingest", async (_req, res) => {
  const ingestion = getIngestion();
  if (!ingestion) {
    res.status(503).json({ message: "Ingestion queue unavailable (Redis not connected)" });
    return;
  }
  await ingestion.queue.add(
    "manual-fetch",
    {},
    {
      removeOnComplete: 100,
      removeOnFail: 100
    }
  );
  res.json({ queued: true });
});

app.post("/api/admin/backfill", async (_req, res) => {
  const ingestion = getIngestion();
  if (!ingestion) {
    res.status(503).json({ message: "Ingestion queue unavailable (Redis not connected)" });
    return;
  }
  await ingestion.queue.add(
    "backfill-trades",
    {},
    {
      jobId: `manual-backfill-${Date.now()}`,
      removeOnComplete: 100,
      removeOnFail: 100,
      attempts: 5,
      backoff: {
        type: "exponential",
        delay: 2000
      }
    }
  );
  res.json({ queued: true, mode: "backfill" });
});

app.get("/api/admin/backfill-state", async (_req, res) => {
  const state = await getBackfillState();
  res.json(state);
});

app.get("/api/admin/backfill-progress", async (_req, res) => {
  const progress = await getBackfillProgress();
  res.json(progress);
});

app.get("/api/admin/runs", async (_req, res) => {
  const runs = await prisma.ingestionRun.findMany({
    orderBy: { startedAt: "desc" },
    take: 50
  });
  res.json({ data: runs });
});

app.get("/api/admin/status", async (_req, res) => {
  const ingestion = getIngestion();
  if (!ingestion) {
    res.json({
      workerRunning: false,
      ingestionEnabled: false,
      queue: { waiting: 0, active: 0, delayed: 0 }
    });
    return;
  }
  const waiting = await ingestion.queue.getWaitingCount();
  const active = await ingestion.queue.getActiveCount();
  const delayed = await ingestion.queue.getDelayedCount();
  res.json({
    workerRunning: await ingestion.worker.isRunning(),
    ingestionEnabled: true,
    queue: { waiting, active, delayed }
  });
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : "Internal error";
  const code = message.includes("Can't reach database server") ? 503 : 500;
  logger.error({ err }, "unhandled request error");
  res.status(code).json({ message });
});

async function bootstrap(): Promise<void> {
  const ingestion = await startIngestion();
  if (ingestion) {
    try {
      await ingestion.schedule();
    } catch (err) {
      logger.error({ err }, "failed to schedule repeatable ingestion");
    }
  }
  app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, ingestion: Boolean(ingestion) }, "First Whale API listening");
  });
}

bootstrap().catch((error) => {
  logger.error({ err: error }, "failed to bootstrap app");
  process.exit(1);
});
