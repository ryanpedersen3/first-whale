CREATE TABLE "BackfillState" (
  "id" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "nextOffset" INTEGER NOT NULL DEFAULT 0,
  "pageSize" INTEGER NOT NULL DEFAULT 100,
  "maxPagesPerRun" INTEGER NOT NULL DEFAULT 10,
  "oldestTradeSeenAt" TIMESTAMP(3),
  "latestTradeSeenAt" TIMESTAMP(3),
  "lastError" TEXT,
  "retryCount" INTEGER NOT NULL DEFAULT 0,
  "lastRunStartedAt" TIMESTAMP(3),
  "lastRunFinishedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BackfillState_pkey" PRIMARY KEY ("id")
);
