const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

function pickString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

async function fetchMarketsPage(baseUrl, limit, offset) {
  const url = `${baseUrl.replace(/\/$/, "")}/markets?limit=${limit}&offset=${offset}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Gamma markets request failed: ${res.status}`);
  const payload = await res.json();
  return Array.isArray(payload) ? payload : [];
}

async function main() {
  const gammaBaseUrl = process.env.POLYMARKET_GAMMA_API_BASE_URL ?? "https://gamma-api.polymarket.com";

  const beforeMissing = await prisma.trade.count({
    where: {
      OR: [{ marketTitle: null }, { marketSlug: null }, { outcome: null }]
    }
  });

  const missingConditions = await prisma.trade.findMany({
    where: {
      OR: [{ marketTitle: null }, { marketSlug: null }, { outcome: null }]
    },
    select: { conditionId: true },
    distinct: ["conditionId"]
  });

  const targetConditionIds = new Set(missingConditions.map((row) => row.conditionId));
  if (targetConditionIds.size === 0) {
    console.log(JSON.stringify({ beforeMissing, afterMissing: 0, updatedConditions: 0 }));
    return;
  }

  const matched = new Map();
  const pageSize = 500;
  const maxPages = 400;

  for (let page = 0; page < maxPages && matched.size < targetConditionIds.size; page += 1) {
    const offset = page * pageSize;
    const markets = await fetchMarketsPage(gammaBaseUrl, pageSize, offset);
    if (markets.length === 0) break;

    for (const market of markets) {
      const conditionId = pickString(market.conditionId);
      if (!conditionId || !targetConditionIds.has(conditionId) || matched.has(conditionId)) {
        continue;
      }

      const outcomesRaw = pickString(market.outcomes);
      let outcome = null;
      if (outcomesRaw) {
        try {
          const parsed = JSON.parse(outcomesRaw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            outcome = pickString(parsed[0]);
          }
        } catch {
          // ignore malformed outcomes
        }
      }

      matched.set(conditionId, {
        marketTitle: pickString(market.question),
        marketSlug: pickString(market.slug),
        outcome
      });
    }
  }

  let updatedConditions = 0;
  for (const [conditionId, metadata] of matched.entries()) {
    if (!metadata.marketTitle && !metadata.marketSlug && !metadata.outcome) continue;
    await prisma.trade.updateMany({
      where: { conditionId },
      data: {
        marketTitle: metadata.marketTitle ?? undefined,
        marketSlug: metadata.marketSlug ?? undefined,
        outcome: metadata.outcome ?? undefined
      }
    });
    updatedConditions += 1;
  }

  const afterMissing = await prisma.trade.count({
    where: {
      OR: [{ marketTitle: null }, { marketSlug: null }, { outcome: null }]
    }
  });

  console.log(
    JSON.stringify({
      beforeMissing,
      afterMissing,
      updatedConditions,
      matchedConditions: matched.size,
      targetConditions: targetConditionIds.size
    })
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
