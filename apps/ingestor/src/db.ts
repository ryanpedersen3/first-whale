import { PrismaClient } from "@prisma/client";
import type { AppEnv } from "./types";

let prismaSingleton: PrismaClient | null = null;

export function createDbClient(env: AppEnv): PrismaClient {
  if (prismaSingleton) return prismaSingleton;
  prismaSingleton = new PrismaClient({
    datasources: { db: { url: env.DATABASE_URL } },
    log: ["warn", "error"]
  });
  return prismaSingleton;
}

/** Among rows in `large_bets`, mark chronologically first per wallet as true and others false. */
export async function recomputeFirstWhaleFlagsForWallet(
  prisma: PrismaClient,
  walletAddress: string
): Promise<void> {
  await prisma.$executeRaw`
    WITH ranked AS (
      SELECT id,
             ROW_NUMBER() OVER (
               ORDER BY trade_timestamp ASC, COALESCE(transaction_hash, '') ASC
             ) AS rn
      FROM large_bets
      WHERE wallet_address = ${walletAddress}
    )
    UPDATE large_bets lb
    SET is_first_bet = (ranked.rn = 1)
    FROM ranked
    WHERE lb.id = ranked.id
  `;
}

export async function recomputeFirstWhaleFlagsAll(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRaw`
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
}

export async function syncWalletFirstTradeFromLargeBets(
  prisma: PrismaClient,
  walletAddress: string
): Promise<void> {
  const minRow = await prisma.largeBet.findFirst({
    where: { walletAddress },
    orderBy: [{ tradeTimestamp: "asc" }, { transactionHash: "asc" }],
    select: { tradeTimestamp: true }
  });
  if (!minRow) return;
  await prisma.walletProfile.updateMany({
    where: { walletAddress },
    data: { firstTradeAt: minRow.tradeTimestamp }
  });
}
