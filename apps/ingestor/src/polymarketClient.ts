import { z } from "zod";
import type { AppEnv, PolymarketTrade, Position } from "./types";
import {
  gammaMarketSchema,
  gammaMarketsResponseSchema,
  polymarketTradesResponseSchema,
  positionSchema
} from "./types";

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export class PolymarketClient {
  constructor(private readonly env: AppEnv) {}

  private parseGammaMarket(
    market: z.infer<typeof gammaMarketSchema>,
    conditionIdFallback: string
  ): {
    conditionId: string;
    title: string | null;
    slug: string | null;
    outcomes: unknown[];
    resolved: boolean;
    winningOutcome: string | null;
  } {
    let outcomes: unknown[] = [];
    let winningOutcome: string | null = null;
    if (market.outcomes) {
      try {
        outcomes = JSON.parse(market.outcomes);
      } catch {
        outcomes = [];
      }
    }
    if (market.outcomePrices && outcomes.length > 0) {
      try {
        const prices = JSON.parse(market.outcomePrices) as unknown[];
        let bestIdx = -1;
        let best = -1;
        for (let i = 0; i < prices.length; i += 1) {
          const val = Number(prices[i]);
          if (Number.isFinite(val) && val > best) {
            best = val;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0 && best >= 0.999 && typeof outcomes[bestIdx] === "string") {
          winningOutcome = outcomes[bestIdx] as string;
        }
      } catch {
        // ignore parse issues
      }
    }
    return {
      conditionId: market.conditionId ?? conditionIdFallback,
      title: market.question ?? null,
      slug: market.slug ?? null,
      outcomes,
      resolved: Boolean(market.resolved ?? market.closed ?? false),
      winningOutcome
    };
  }

  private async fetchJsonWithRetry<T>(
    url: string,
    schema: z.ZodType<T>
  ): Promise<T> {
    let attempt = 0;
    let waitMs = 300;
    while (true) {
      try {
        const res = await fetch(url, { headers: { accept: "application/json" } });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} for ${url}`);
        }
        const payload = await res.json();
        return schema.parse(payload);
      } catch (error) {
        attempt += 1;
        if (attempt > this.env.REQUEST_RETRIES) {
          throw error;
        }
        await sleep(waitMs);
        waitMs *= 2;
      }
    }
  }

  async fetchTradesPage(args: {
    limit: number;
    offset?: number;
    cursor?: string;
  }): Promise<{ trades: PolymarketTrade[]; nextCursor?: string }> {
    const params = new URLSearchParams();
    params.set("limit", String(args.limit));
    if (typeof args.offset === "number") {
      params.set("offset", String(args.offset));
    }
    if (args.cursor) {
      params.set("cursor", args.cursor);
    }
    const url = `${this.env.POLYMARKET_DATA_API_BASE_URL}/trades?${params.toString()}`;
    const parsed = await this.fetchJsonWithRetry(url, polymarketTradesResponseSchema);
    if (Array.isArray(parsed)) {
      return { trades: parsed };
    }
    return { trades: parsed.trades ?? [], nextCursor: parsed.nextCursor };
  }

  async fetchTradesByConditionPage(args: {
    conditionId: string;
    limit: number;
    offset?: number;
  }): Promise<{ trades: PolymarketTrade[] }> {
    const params = new URLSearchParams();
    params.set("limit", String(args.limit));
    params.set("market", args.conditionId);
    if (typeof args.offset === "number") {
      params.set("offset", String(args.offset));
    }
    const url = `${this.env.POLYMARKET_DATA_API_BASE_URL}/trades?${params.toString()}`;
    const parsed = await this.fetchJsonWithRetry(url, polymarketTradesResponseSchema);
    if (Array.isArray(parsed)) return { trades: parsed };
    return { trades: parsed.trades ?? [] };
  }

  async fetchClosedMarketsPage(args: {
    limit: number;
    offset: number;
  }): Promise<Array<z.infer<typeof gammaMarketSchema>>> {
    const params = new URLSearchParams();
    params.set("closed", "true");
    params.set("limit", String(args.limit));
    params.set("offset", String(args.offset));
    params.set("order", "volume");
    params.set("ascending", "false");
    const url = `${this.env.POLYMARKET_GAMMA_API_BASE_URL}/markets?${params.toString()}`;
    return this.fetchJsonWithRetry(url, gammaMarketsResponseSchema);
  }

  async fetchMarketByConditionId(conditionId: string): Promise<{
    conditionId: string;
    title: string | null;
    slug: string | null;
    outcomes: unknown[];
    resolved: boolean;
    winningOutcome: string | null;
  } | null> {
    const url = `${this.env.POLYMARKET_GAMMA_API_BASE_URL}/markets?conditionId=${conditionId}`;
    let parsed: z.infer<typeof gammaMarketSchema>;
    try {
      const rows = await this.fetchJsonWithRetry(url, gammaMarketsResponseSchema);
      if (!rows.length) {
        return null;
      }
      const exact = rows.find((row) => row.conditionId === conditionId);
      if (!exact) {
        return null;
      }
      parsed = exact;
    } catch {
      return null;
    }
    return this.parseGammaMarket(parsed, conditionId);
  }

  async fetchMarketBySlug(slug: string): Promise<{
    conditionId: string;
    title: string | null;
    slug: string | null;
    outcomes: unknown[];
    resolved: boolean;
    winningOutcome: string | null;
  } | null> {
    const closedUrl = `${this.env.POLYMARKET_GAMMA_API_BASE_URL}/markets?slug=${encodeURIComponent(slug)}&closed=true`;
    const openUrl = `${this.env.POLYMARKET_GAMMA_API_BASE_URL}/markets?slug=${encodeURIComponent(slug)}`;
    try {
      const closedRows = await this.fetchJsonWithRetry(closedUrl, gammaMarketsResponseSchema);
      if (closedRows.length > 0) {
        return this.parseGammaMarket(closedRows[0], closedRows[0].conditionId ?? "");
      }
      const rows = await this.fetchJsonWithRetry(openUrl, gammaMarketsResponseSchema);
      if (rows.length > 0) {
        return this.parseGammaMarket(rows[0], rows[0].conditionId ?? "");
      }
      return null;
    } catch {
      return null;
    }
  }

  async fetchPositionsByWallet(walletAddress: string): Promise<Position[]> {
    const params = new URLSearchParams();
    params.set("user", walletAddress);
    const url = `${this.env.POLYMARKET_DATA_API_BASE_URL}/positions?${params.toString()}`;
    const parsed = await this.fetchJsonWithRetry(url, z.array(positionSchema));
    return parsed;
  }
}
