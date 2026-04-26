import { LivePolymarketProvider, MockPolymarketProvider } from "@first-whale/polymarket";
import { env } from "./env";

export const polymarketProvider = env.USE_MOCK_POLYMARKET
  ? new MockPolymarketProvider()
  : new LivePolymarketProvider(env.POLYMARKET_DATA_API_BASE_URL, env.POLYMARKET_GAMMA_API_BASE_URL);
