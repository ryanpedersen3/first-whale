import { calculateNotional, type MarketMetadata, type NormalizedTrade } from "@first-whale/shared";

type FetchTradesArgs = {
  limit?: number;
  cursor?: string;
  offset?: number;
};

export interface IPolymarketProvider {
  fetchRecentTrades(args?: FetchTradesArgs): Promise<{ trades: NormalizedTrade[]; nextCursor?: string }>;
  fetchMarket(conditionId: string): Promise<MarketMetadata | null>;
}

export class MockPolymarketProvider implements IPolymarketProvider {
  async fetchRecentTrades(): Promise<{ trades: NormalizedTrade[]; nextCursor?: string }> {
    const now = new Date();
    const trades: NormalizedTrade[] = [
      {
        walletAddress: "0xF1a9eA66f999c3878990111A0A40dAE3b20d0021",
        conditionId: "condition-mock-1",
        timestamp: new Date(now.getTime() - 30_000),
        side: "BUY",
        outcome: "YES",
        price: "0.56",
        size: "25000",
        notional: calculateNotional("0.56", "25000"),
        transactionHash: "0xmocktx001",
        marketSlug: "will-fed-cut-rates",
        marketTitle: "Will the Fed cut rates this quarter?",
        raw: { source: "mock" }
      }
    ];
    return { trades };
  }

  async fetchMarket(conditionId: string): Promise<MarketMetadata | null> {
    return {
      conditionId,
      marketSlug: "will-fed-cut-rates",
      marketTitle: "Will the Fed cut rates this quarter?",
      outcome: "YES",
      marketUrl: "https://polymarket.com/event/will-fed-cut-rates"
    };
  }
}

export class LivePolymarketProvider implements IPolymarketProvider {
  constructor(
    private readonly dataApiBaseUrl: string,
    private readonly gammaApiBaseUrl: string
  ) {}

  private async fetchWithRetry(url: string, retries = 3): Promise<unknown> {
    let lastError: unknown;
    for (let i = 0; i < retries; i += 1) {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error(`Request failed: ${res.status}`);
        }
        return await res.json();
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 300 * (i + 1)));
      }
    }
    throw lastError;
  }

  async fetchRecentTrades(args?: FetchTradesArgs): Promise<{ trades: NormalizedTrade[]; nextCursor?: string }> {
    const limit = args?.limit ?? 100;
    const cursorQuery = args?.cursor ? `&cursor=${encodeURIComponent(args.cursor)}` : "";
    const offsetQuery = typeof args?.offset === "number" ? `&offset=${args.offset}` : "";
    const url = `${this.dataApiBaseUrl}/trades?limit=${limit}${cursorQuery}${offsetQuery}`;
    const payload = (await this.fetchWithRetry(url)) as
      | Array<Record<string, unknown>>
      | {
          trades?: Array<Record<string, unknown>>;
          nextCursor?: string;
        };
    const rawTrades = Array.isArray(payload) ? payload : (payload.trades ?? []);
    const nextCursor = Array.isArray(payload) ? undefined : payload.nextCursor;

    const trades = rawTrades.map((trade) => {
      const walletAddress = String(trade.proxyWallet ?? trade.user ?? "");
      const price = String(trade.price ?? "0");
      const size = String(trade.size ?? "0");
      const rawTimestamp = trade.timestamp;
      const timestamp =
        typeof rawTimestamp === "number"
          ? new Date(rawTimestamp * 1000)
          : new Date(String(rawTimestamp ?? new Date().toISOString()));
      return {
        walletAddress,
        conditionId: String(trade.conditionId ?? ""),
        timestamp,
        side: String(trade.side ?? "UNKNOWN").toUpperCase() as "BUY" | "SELL" | "UNKNOWN",
        outcome: trade.outcome ? String(trade.outcome) : null,
        price,
        size,
        notional: calculateNotional(price, size),
        transactionHash: trade.transactionHash ? String(trade.transactionHash) : null,
        marketSlug: trade.marketSlug ? String(trade.marketSlug) : trade.slug ? String(trade.slug) : null,
        marketTitle: trade.marketTitle ? String(trade.marketTitle) : trade.title ? String(trade.title) : null,
        raw: trade
      } satisfies NormalizedTrade;
    });
    return { trades, nextCursor };
  }

  async fetchMarket(conditionId: string): Promise<MarketMetadata | null> {
    const url = `${this.gammaApiBaseUrl}/markets/${conditionId}`;
    try {
      const payload = (await this.fetchWithRetry(url, 2)) as Record<string, unknown>;
      return {
        conditionId,
        marketTitle: payload.question ? String(payload.question) : null,
        marketSlug: payload.slug ? String(payload.slug) : null,
        outcome: payload.outcome ? String(payload.outcome) : null,
        marketUrl: payload.slug ? `https://polymarket.com/event/${String(payload.slug)}` : null
      };
    } catch {
      return null;
    }
  }
}
