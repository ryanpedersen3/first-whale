import Decimal from "decimal.js";
import { z } from "zod";

export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  POLYMARKET_DATA_API_BASE_URL: z.string().url().default("https://data-api.polymarket.com"),
  POLYMARKET_GAMMA_API_BASE_URL: z.string().url().default("https://gamma-api.polymarket.com"),
  POLYMARKET_ORDERBOOK_SUBGRAPH_URL: z
    .string()
    .url()
    .default("https://api.goldsky.com/api/public/project_cl6mb8i9h0003e201j6li0diw/subgraphs/orderbook-subgraph/0.0.1/gn"),
  INGESTION_INTERVAL_SECONDS: z.coerce.number().int().positive().default(60),
  BACKFILL_AUTO_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  BACKFILL_INTERVAL_SECONDS: z.coerce.number().int().positive().default(120),
  WHALE_THRESHOLD_USD: z.coerce.number().positive().default(10000),
  USE_MOCK_POLYMARKET: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.string().default("info"),
  /** Server-side only (e.g. same `OPENAI_API_KEY` as WeatherBet / OpenAI dashboard). Used by `/api/chat`. */
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_CHAT_MODEL: z.string().default("gpt-4o-mini")
});

export type AppEnv = z.infer<typeof envSchema>;

export const tradeSideSchema = z.enum(["BUY", "SELL", "UNKNOWN"]);
export type TradeSide = z.infer<typeof tradeSideSchema>;

export type NormalizedTrade = {
  walletAddress: string;
  conditionId: string;
  timestamp: Date;
  side: TradeSide;
  outcome?: string | null;
  price: string;
  size: string;
  notional: string;
  transactionHash?: string | null;
  marketSlug?: string | null;
  marketTitle?: string | null;
  raw: Record<string, unknown>;
};

export type MarketMetadata = {
  conditionId: string;
  marketTitle?: string | null;
  marketSlug?: string | null;
  outcome?: string | null;
  marketUrl?: string | null;
};

export function calculateNotional(price: string, size: string): string {
  return new Decimal(price).mul(new Decimal(size)).toFixed(8);
}

export function shortAddress(address: string): string {
  if (address.length < 10) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

/**
 * Renders a fixed UTC string. Safe for React SSR/CSR: identical on Node and in the browser
 * (unlike toLocaleString(), which can differ by runtime locale/ICU).
 */
export function formatDateTimeUtc(input: string | number | Date): string {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return "—";
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const h = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  const s = String(d.getUTCSeconds()).padStart(2, "0");
  return `${y}-${m}-${day} ${h}:${min}:${s} UTC`;
}

/** Count items whose `detectedAt` falls in the same UTC calendar day as `reference` (default: now, only used in SSR). */
export function countDetectionsOnUtcDay<T extends { detectedAt: string }>(
  items: T[],
  reference: Date
): number {
  const y = reference.getUTCFullYear();
  const m = reference.getUTCMonth();
  const d = reference.getUTCDate();
  const dayStart = Date.UTC(y, m, d, 0, 0, 0, 0);
  const dayEnd = dayStart + 24 * 60 * 60 * 1000;
  return items.filter((a) => {
    const t = new Date(a.detectedAt).getTime();
    return t >= dayStart && t < dayEnd;
  }).length;
}

export function shouldCreateWhaleAlert(notional: string, threshold: number): boolean {
  return new Decimal(notional).gte(threshold);
}

/** Coerce JSON/API values to finite numbers for PnL math. */
export function parseNumberLoose(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Per-trade realized PnL when the market is resolved and `winningOutcome` matches Gamma/Polymarket labels.
 * BUY win: size − notional; BUY lose: −notional. SELL win: −(size − notional); SELL lose: +notional.
 */
export function computeResolvedTradePnl(
  trade: {
    side?: string;
    outcome?: string;
    notional: unknown;
    size: unknown;
  },
  winningOutcome: string | undefined
): number | null {
  if (!winningOutcome) return null;
  const side = typeof trade.side === "string" ? trade.side.toUpperCase() : "";
  const tradeOutcome = typeof trade.outcome === "string" ? trade.outcome : null;
  const notional = parseNumberLoose(trade.notional);
  const size = parseNumberLoose(trade.size);
  if (!tradeOutcome || notional == null || size == null) return null;
  const winSelectedOutcome = tradeOutcome.toLowerCase() === winningOutcome.toLowerCase();
  if (side === "BUY") {
    return winSelectedOutcome ? size - notional : -notional;
  }
  if (side === "SELL") {
    return winSelectedOutcome ? -(size - notional) : notional;
  }
  return null;
}
