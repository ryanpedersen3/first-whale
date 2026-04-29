import { z } from "zod";

export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  POLL_INTERVAL_SECONDS: z.coerce.number().int().min(10).default(60),
  MIN_NOTIONAL_USD: z.coerce.number().positive().default(10_000),
  POLYMARKET_DATA_API_BASE_URL: z.string().url().default("https://data-api.polymarket.com"),
  POLYMARKET_GAMMA_API_BASE_URL: z.string().url().default("https://gamma-api.polymarket.com"),
  INGEST_BATCH_SIZE: z.coerce.number().int().min(10).max(1000).default(200),
  INGEST_MAX_BACKFILL_PAGES: z.coerce.number().int().min(1).max(100000).default(2000),
  REQUEST_RETRIES: z.coerce.number().int().min(0).max(10).default(4)
});

export type AppEnv = z.infer<typeof envSchema>;

export const polymarketTradeSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  proxyWallet: z.string().optional(),
  user: z.string().optional(),
  conditionId: z.string(),
  side: z.string().optional(),
  outcome: z.string().nullable().optional(),
  price: z.union([z.string(), z.number()]),
  size: z.union([z.string(), z.number()]),
  timestamp: z.union([z.string(), z.number()]),
  transactionHash: z.string().nullable().optional(),
  marketTitle: z.string().optional(),
  title: z.string().optional(),
  marketSlug: z.string().optional(),
  slug: z.string().optional()
});

export const polymarketTradesResponseSchema = z.union([
  z.array(polymarketTradeSchema),
  z.object({
    trades: z.array(polymarketTradeSchema).default([]),
    nextCursor: z.string().optional()
  })
]);

export type PolymarketTrade = z.infer<typeof polymarketTradeSchema>;

export const gammaMarketSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  conditionId: z.string(),
  question: z.string().nullable().optional(),
  slug: z.string().nullable().optional(),
  volume: z.union([z.string(), z.number()]).nullable().optional(),
  outcomes: z.string().nullable().optional(),
  outcomePrices: z.string().nullable().optional(),
  resolved: z.boolean().optional(),
  closed: z.boolean().optional()
});

export const gammaMarketsResponseSchema = z.array(gammaMarketSchema);

export const positionSchema = z.object({
  conditionId: z.string().optional(),
  market: z.string().optional(),
  title: z.string().optional(),
  slug: z.string().optional(),
  outcome: z.string().optional(),
  cashPnl: z.union([z.number(), z.string()]).optional(),
  realizedPnl: z.union([z.number(), z.string()]).optional(),
  initialValue: z.union([z.number(), z.string()]).optional()
});

export type Position = z.infer<typeof positionSchema>;
