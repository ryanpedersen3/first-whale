const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

function pickString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readFromRaw(raw) {
  if (!raw || typeof raw !== "object") return { marketTitle: null, marketSlug: null, outcome: null };
  const marketTitle = pickString(raw.marketTitle) ?? pickString(raw.title);
  const marketSlug = pickString(raw.marketSlug) ?? pickString(raw.slug);
  const outcome = pickString(raw.outcome);
  return { marketTitle, marketSlug, outcome };
}

async function fetchFromGamma(baseUrl, conditionId) {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/markets/${conditionId}`);
    if (!res.ok) return { marketTitle: null, marketSlug: null, outcome: null };
    const payload = await res.json();
    return {
      marketTitle: pickString(payload.question),
      marketSlug: pickString(payload.slug),
      outcome: pickString(payload.outcome)
    };
  } catch {
    return { marketTitle: null, marketSlug: null, outcome: null };
  }
}

async function main() {
  const gammaBaseUrl = process.env.POLYMARKET_GAMMA_API_BASE_URL ?? "https://gamma-api.polymarket.com";

  const before = await prisma.trade.count({
    where: {
      OR: [{ marketTitle: null }, { marketSlug: null }, { outcome: null }]
    }
  });

  const conditionRows = await prisma.trade.groupBy({
    by: ["conditionId"],
    _count: { _all: true },
    orderBy: { conditionId: "asc" }
  });

  let updatedConditions = 0;
  for (const row of conditionRows) {
    const sample = await prisma.trade.findFirst({
      where: { conditionId: row.conditionId },
      orderBy: { createdAt: "desc" },
      select: {
        rawJson: true,
        marketTitle: true,
        marketSlug: true,
        outcome: true
      }
    });
    if (!sample) continue;

    const raw = readFromRaw(sample.rawJson);
    const gamma = await fetchFromGamma(gammaBaseUrl, row.conditionId);

    const marketTitle = pickString(sample.marketTitle) ?? raw.marketTitle ?? gamma.marketTitle;
    const marketSlug = pickString(sample.marketSlug) ?? raw.marketSlug ?? gamma.marketSlug;
    const outcome = pickString(sample.outcome) ?? raw.outcome ?? gamma.outcome;

    if (!marketTitle && !marketSlug && !outcome) continue;

    await prisma.trade.updateMany({
      where: { conditionId: row.conditionId },
      data: {
        marketTitle: marketTitle ?? undefined,
        marketSlug: marketSlug ?? undefined,
        outcome: outcome ?? undefined
      }
    });
    updatedConditions += 1;
  }

  const after = await prisma.trade.count({
    where: {
      OR: [{ marketTitle: null }, { marketSlug: null }, { outcome: null }]
    }
  });

  console.log(JSON.stringify({ beforeMissingRows: before, afterMissingRows: after, updatedConditions }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
