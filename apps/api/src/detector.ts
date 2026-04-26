import type { PrismaClient, WhaleAlertStatus } from "@prisma/client";
import { shouldCreateWhaleAlert, type NormalizedTrade } from "@first-whale/shared";

export class FirstTimeBetDetector {
  constructor(private readonly prisma: PrismaClient, private readonly whaleThresholdUsd: number) {}

  async processTrade(trade: NormalizedTrade): Promise<{ alertCreated: boolean; tradeId: string }> {
    const dedupeKey = `${trade.transactionHash ?? "nohash"}:${trade.walletAddress}:${trade.conditionId}:${trade.timestamp.toISOString()}`;
    const existingTrade = await this.prisma.trade.findUnique({
      where: { dedupeKey }
    });
    if (existingTrade) {
      return { alertCreated: false, tradeId: existingTrade.id };
    }
    const existingWallet = await this.prisma.wallet.findUnique({
      where: { address: trade.walletAddress }
    });
    if (!existingWallet) {
      // Ensure wallet exists before inserting Trade due FK on walletAddress.
      await this.prisma.wallet.upsert({
        where: { address: trade.walletAddress },
        update: {},
        create: {
          address: trade.walletAddress,
          firstSeenAt: trade.timestamp,
          totalTradesSeen: 0
        }
      });
    }

    const createdTrade = await this.prisma.trade.upsert({
      where: {
        dedupeKey
      },
      update: {
        marketSlug: trade.marketSlug ?? undefined,
        marketTitle: trade.marketTitle ?? undefined,
        outcome: trade.outcome ?? undefined
      },
      create: {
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

    if (!existingWallet) {
      const wallet = await this.prisma.wallet.update({
        where: { address: trade.walletAddress },
        data: {
          firstSeenAt: trade.timestamp,
          firstTradeId: createdTrade.id,
          totalTradesSeen: 1
        }
      });

      const isWhale = shouldCreateWhaleAlert(trade.notional, this.whaleThresholdUsd);
      if (isWhale) {
        await this.prisma.whaleAlert.create({
          data: {
            walletAddress: wallet.address,
            tradeId: createdTrade.id,
            notional: trade.notional,
            detectedAt: new Date(),
            alertType: "FIRST_TRADE_OVER_10K"
          }
        });
        return { alertCreated: true, tradeId: createdTrade.id };
      }

      return { alertCreated: false, tradeId: createdTrade.id };
    }

    // Handle late-arriving older trades and invalidate old alert if needed.
    if (trade.timestamp < existingWallet.firstSeenAt) {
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
      const isWhale = shouldCreateWhaleAlert(trade.notional, this.whaleThresholdUsd);
      if (isWhale) {
        await this.prisma.whaleAlert.create({
          data: {
            walletAddress: trade.walletAddress,
            tradeId: createdTrade.id,
            notional: trade.notional,
            detectedAt: new Date(),
            alertType: "FIRST_TRADE_OVER_10K",
            status: "ACTIVE"
          }
        });
        return { alertCreated: true, tradeId: createdTrade.id };
      }
      return { alertCreated: false, tradeId: createdTrade.id };
    }

    await this.prisma.wallet.update({
      where: { address: trade.walletAddress },
      data: {
        totalTradesSeen: { increment: 1 }
      }
    });
    return { alertCreated: false, tradeId: createdTrade.id };
  }
}
