export const MARKET_CATEGORIES = [
  "all",
  "sports",
  "politics",
  "crypto",
  "finance",
  "world",
  "pop-culture",
  "science-tech",
  "other"
] as const;

export type MarketCategory = (typeof MARKET_CATEGORIES)[number];

const CATEGORY_KEYWORDS: Record<Exclude<MarketCategory, "all" | "other">, string[]> = {
  sports: [
    "nba",
    "nfl",
    "mlb",
    "nhl",
    "soccer",
    "football",
    "baseball",
    "basketball",
    "tennis",
    "golf",
    "fight",
    "ufc",
    "championship",
    "playoff",
    "world cup",
    "super bowl"
  ],
  politics: [
    "election",
    "president",
    "presidential",
    "senate",
    "house",
    "governor",
    "democrat",
    "republican",
    "gop",
    "trump",
    "biden",
    "candidate",
    "vote"
  ],
  crypto: ["bitcoin", "btc", "ethereum", "eth", "solana", "crypto", "token", "coin", "airdrop"],
  finance: ["fed", "fomc", "cpi", "inflation", "rate cut", "rate hike", "spx", "s&p", "nasdaq", "dow", "recession"],
  world: ["war", "ceasefire", "ukraine", "russia", "china", "taiwan", "israel", "gaza", "iran", "nato", "un"],
  "pop-culture": ["oscar", "grammy", "emmy", "movie", "album", "song", "celebrity", "tiktok", "youtube", "tv show"],
  "science-tech": ["ai", "openai", "xai", "spacex", "launch", "nasa", "robot", "chip", "gpu", "tech"]
};

export function parseCategory(raw: unknown): MarketCategory {
  const value = String(raw ?? "").toLowerCase();
  return (MARKET_CATEGORIES as readonly string[]).includes(value) ? (value as MarketCategory) : "all";
}

export function categorizeMarketTitle(title: string | null | undefined): MarketCategory {
  const t = String(title ?? "").toLowerCase();
  if (!t) return "other";
  for (const [category, words] of Object.entries(CATEGORY_KEYWORDS) as Array<
    [Exclude<MarketCategory, "all" | "other">, string[]]
  >) {
    if (words.some((w) => t.includes(w))) return category;
  }
  return "other";
}

export function matchesCategory(title: string | null | undefined, category: MarketCategory): boolean {
  if (category === "all") return true;
  return categorizeMarketTitle(title) === category;
}

