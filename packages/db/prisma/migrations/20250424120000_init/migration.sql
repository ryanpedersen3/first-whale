-- CreateEnum
CREATE TYPE "WhaleAlertType" AS ENUM ('FIRST_TRADE_OVER_10K');

-- CreateEnum
CREATE TYPE "WhaleAlertStatus" AS ENUM ('ACTIVE', 'INVALIDATED');

-- CreateTable
CREATE TABLE "Wallet" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "firstTradeId" TEXT,
    "totalTradesSeen" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Trade" (
    "id" TEXT NOT NULL,
    "walletAddress" TEXT NOT NULL,
    "conditionId" TEXT NOT NULL,
    "marketSlug" TEXT,
    "marketTitle" TEXT,
    "side" TEXT NOT NULL,
    "outcome" TEXT,
    "price" DECIMAL(30,10) NOT NULL,
    "size" DECIMAL(30,10) NOT NULL,
    "notional" DECIMAL(30,10) NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "transactionHash" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "rawJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Trade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhaleAlert" (
    "id" TEXT NOT NULL,
    "walletAddress" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "notional" DECIMAL(30,10) NOT NULL,
    "alertType" "WhaleAlertType" NOT NULL DEFAULT 'FIRST_TRADE_OVER_10K',
    "status" "WhaleAlertStatus" NOT NULL DEFAULT 'ACTIVE',
    "detectedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhaleAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestionRun" (
    "id" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "tradesFetched" INTEGER NOT NULL DEFAULT 0,
    "alertsCreated" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,

    CONSTRAINT "IngestionRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Wallet_address_key" ON "Wallet"("address");

-- CreateIndex
CREATE UNIQUE INDEX "Trade_dedupeKey_key" ON "Trade"("dedupeKey");

-- CreateIndex
CREATE INDEX "Trade_walletAddress_timestamp_idx" ON "Trade"("walletAddress", "timestamp");

-- CreateIndex
CREATE INDEX "Trade_timestamp_idx" ON "Trade"("timestamp");

-- CreateIndex
CREATE INDEX "WhaleAlert_detectedAt_idx" ON "WhaleAlert"("detectedAt");

-- AddForeignKey
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_firstTradeId_fkey" FOREIGN KEY ("firstTradeId") REFERENCES "Trade"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_walletAddress_fkey" FOREIGN KEY ("walletAddress") REFERENCES "Wallet"("address") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhaleAlert" ADD CONSTRAINT "WhaleAlert_walletAddress_fkey" FOREIGN KEY ("walletAddress") REFERENCES "Wallet"("address") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhaleAlert" ADD CONSTRAINT "WhaleAlert_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "Trade"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
