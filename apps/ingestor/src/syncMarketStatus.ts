import { config } from "dotenv";
import pino from "pino";
import { resolve } from "path";
import { Prisma } from "@prisma/client";
import { createDbClient } from "./db";
import { PolymarketClient } from "./polymarketClient";
import { envSchema } from "./types";

config({ path: resolve(__dirname, "../../../.env"), override: true });

const logger = pino({ name: "market-status-sync" });

export async function syncMarketStatus(): Promise<void> {
  const env = envSchema.parse(process.env);
  const db = createDbClient(env);
  const client = new PolymarketClient(env);

  const rows = await db.market.findMany({
    select: { conditionId: true, marketSlug: true },
    where: {
      largeBets: {
        some: {}
      }
    }
  });
  const conditionIds = rows.map((r) => r.conditionId);

  let updated = 0;
  let resolvedNow = 0;
  let missing = 0;

  for (const row of rows) {
    const trade = await db.largeBet.findFirst({
      where: { conditionId: row.conditionId },
      select: { rawTrade: true }
    });
    const raw = (trade?.rawTrade ?? {}) as Record<string, unknown>;
    const rawSlug = typeof raw.slug === "string" ? raw.slug : null;
    const slug = rawSlug ?? row.marketSlug ?? null;
    const marketBySlug = slug ? await client.fetchMarketBySlug(slug) : null;
    const market = marketBySlug ?? (!slug ? await client.fetchMarketByConditionId(row.conditionId) : null);
    if (!market) {
      missing += 1;
      continue;
    }
    const conditionId = row.conditionId;
    await db.market.upsert({
      where: { conditionId },
      update: {
        title: market.title ?? "Unknown market",
        marketSlug: market.slug ?? undefined,
        outcomes: (market.outcomes ?? []) as Prisma.JsonArray,
        resolved: market.resolved,
        winningOutcome: market.winningOutcome ?? undefined
      },
      create: {
        conditionId,
        title: market.title ?? "Unknown market",
        marketSlug: market.slug ?? null,
        outcomes: (market.outcomes ?? []) as Prisma.JsonArray,
        resolved: market.resolved,
        winningOutcome: market.winningOutcome
      }
    });
    updated += 1;
    if (market.resolved) resolvedNow += 1;
  }

  logger.info(
    {
      conditionIds: conditionIds.length,
      updated,
      resolvedNow,
      missing
    },
    "market status sync completed"
  );
}

if (require.main === module) {
  syncMarketStatus().catch((error) => {
    logger.error({ err: error }, "market status sync failed");
    process.exit(1);
  });
}

