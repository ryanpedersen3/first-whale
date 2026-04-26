import "express-async-errors";
import express from "express";
import pinoHttp from "pino-http";
import cors from "cors";
import { prisma } from "@first-whale/db";
import { env } from "./env";
import { logger } from "./logger";
import { AlertService } from "./alert-service";
import { getBackfillProgress, getBackfillState, getIngestion, startIngestion } from "./worker";
import { simpleRateLimit } from "./rate-limit";

const app = express();
const alertService = new AlertService(prisma);

app.use(express.json());
app.use(cors());
app.use(simpleRateLimit);
app.use(
  pinoHttp({
    logger
  })
);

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

  const alerts = await alertService.listAlerts({
    page,
    pageSize,
    minNotional,
    market,
    side,
    fromDate,
    toDate
  });
  res.json({ data: alerts, page, pageSize });
});

app.get("/api/wallets/:address", async (req, res) => {
  const address = req.params.address;
  const wallet = await prisma.wallet.findUnique({
    where: { address },
    include: {
      trades: {
        orderBy: { timestamp: "asc" }
      },
      firstTrade: true
    }
  });
  if (!wallet) {
    res.status(404).json({ message: "Wallet not found" });
    return;
  }
  res.json(wallet);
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
