import type { PrismaClient, WhaleAlertStatus } from "@prisma/client";
import { shouldCreateWhaleAlert, type NormalizedTrade } from "@first-whale/shared";

export class FirstTimeBetDetector {
  constructor(private readonly prisma: PrismaClient, private readonly whaleThresholdUsd: number) {}

  shouldProcessTrade(trade: NormalizedTrade): boolean {
    return shouldCreateWhaleAlert(trade.notional, this.whaleThresholdUsd);
  }

  async processTrade(trade: NormalizedTrade): Promise<{ alertCreated: boolean; tradeId?: string }> {
    if (!this.shouldProcessTrade(trade)) {
      return { alertCreated: false };
    }

    const dedupeKey = `${trade.transactionHash ?? "nohash"}:${trade.walletAddress}:${trade.conditionId}:${trade.timestamp.toISOString()}`;
    const existingTrade = await this.prisma.trade.findUnique({
      where: { dedupeKey }
    });
    if (existingTrade) {
      return { alertCreated: false, tradeId: existingTrade.id };
    }

    await this.prisma.wallet.upsert({
      where: { address: trade.walletAddress },
      update: {},
      create: {
        address: trade.walletAddress,
        firstSeenAt: trade.timestamp,
        totalTradesSeen: 0
      }
    });

    const createdTrade = await this.prisma.trade.create({
      data: {
        walletAddress: trade.walletAddress,
        conditionId: trade.conditionId,
        marketSlug: trade.marketSlug ?? null,
        marketTitle: trade.marketTitle ?? null,
        side: trade.side,
        outcome: trade.outcome ?? null,
        price: trade.price,
        size: trade.size,
        notional: trade.notional,
        timestamp: trade.timestamp,
        transactionHash: trade.transactionHash ?? null,
        dedupeKey,
        rawJson: trade.raw as any
      }
    });

    const wallet = await this.prisma.wallet.findUnique({
      where: { address: trade.walletAddress }
    });
    if (!wallet) {
      return { alertCreated: false, tradeId: createdTrade.id };
    }

    // Keep firstSeenAt / firstTradeId pointing at the earliest qualifying trade we persisted.
    if (wallet.firstTradeId == null || trade.timestamp < wallet.firstSeenAt) {
      await this.prisma.wallet.update({
        where: { address: trade.walletAddress },
        data: {
          firstSeenAt: trade.timestamp,
          firstTradeId: createdTrade.id,
          totalTradesSeen: { increment: 1 }
        }
      });

      await this.prisma.whaleAlert.updateMany({
        where: {
          walletAddress: trade.walletAddress,
          status: "ACTIVE" satisfies WhaleAlertStatus
        },
        data: {
          status: "INVALIDATED"
        }
      });

      await this.prisma.whaleAlert.create({
        data: {
          walletAddress: trade.walletAddress,
          tradeId: createdTrade.id,
          notional: trade.notional,
          detectedAt: new Date(),
          alertType: "FIRST_TRADE_OVER_10K",
          status: "ACTIVE" satisfies WhaleAlertStatus
        }
      });
      return { alertCreated: true, tradeId: createdTrade.id };
    }

    await this.prisma.wallet.update({
      where: { address: trade.walletAddress },
      data: { totalTradesSeen: { increment: 1 } }
    });
    return { alertCreated: false, tradeId: createdTrade.id };
  }
}
