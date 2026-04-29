/**
 * Sets large_bets.is_first_bet for every row: true only for the earliest whale trade
 * per wallet (order: trade_timestamp ASC, transaction_hash ASC). Syncs wallets.first_trade_at
 * to MIN(large_bets.trade_timestamp) per wallet.
 *
 * Usage (from repo root): pnpm run db:backfill-first-bet
 */
const { PrismaClient } = require("@prisma/client");

async function main() {
  const prisma = new PrismaClient();
  try {
    const updatedFlags = await prisma.$executeRaw`
      WITH ranked AS (
        SELECT id,
               ROW_NUMBER() OVER (
                 PARTITION BY wallet_address
                 ORDER BY trade_timestamp ASC, COALESCE(transaction_hash, '') ASC
               ) AS rn
        FROM large_bets
      )
      UPDATE large_bets lb
      SET is_first_bet = (ranked.rn = 1)
      FROM ranked
      WHERE lb.id = ranked.id
    `;

    const updatedWallets = await prisma.$executeRaw`
      UPDATE wallets w
      SET first_trade_at = sub.min_ts
      FROM (
        SELECT wallet_address, MIN(trade_timestamp) AS min_ts
        FROM large_bets
        GROUP BY wallet_address
      ) sub
      WHERE w.wallet_address = sub.wallet_address
    `;

    console.log(
      JSON.stringify(
        {
          ok: true,
          largeBetsRowsTouched: Number(updatedFlags),
          walletRowsUpdated: Number(updatedWallets)
        },
        null,
        2
      )
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
