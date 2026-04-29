const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

async function main() {
  const rows = await prisma.trade.findMany({
    select: { marketTitle: true, marketSlug: true, outcome: true }
  });
  const total = rows.length;
  const missingTitle = rows.filter((row) => row.marketTitle == null).length;
  const missingSlug = rows.filter((row) => row.marketSlug == null).length;
  const missingOutcome = rows.filter((row) => row.outcome == null).length;
  const missingAny = rows.filter(
    (row) => row.marketTitle == null || row.marketSlug == null || row.outcome == null
  ).length;

  console.log(JSON.stringify({ total, missingTitle, missingSlug, missingOutcome, missingAny }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
