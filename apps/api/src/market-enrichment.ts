import type { PrismaClient } from "@prisma/client";
import type { IPolymarketProvider } from "@first-whale/polymarket";
import type { NormalizedTrade } from "@first-whale/shared";

export class MarketEnrichmentService {
  constructor(private readonly provider: IPolymarketProvider, private readonly prisma: PrismaClient) {}

  async enrichTrade(trade: NormalizedTrade): Promise<NormalizedTrade> {
    if (trade.marketTitle && trade.marketSlug) return trade;
    const metadata = await this.provider.fetchMarket(trade.conditionId);
    if (!metadata) return trade;

    await this.prisma.trade.updateMany({
      where: { conditionId: trade.conditionId },
      data: {
        marketTitle: metadata.marketTitle ?? undefined,
        marketSlug: metadata.marketSlug ?? undefined,
        outcome: metadata.outcome ?? undefined
      }
    });
    return {
      ...trade,
      marketTitle: trade.marketTitle ?? metadata.marketTitle ?? null,
      marketSlug: trade.marketSlug ?? metadata.marketSlug ?? null,
      outcome: trade.outcome ?? metadata.outcome ?? null
    };
  }
}
