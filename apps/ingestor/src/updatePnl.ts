import { config } from "dotenv";
import pino from "pino";
import { Prisma } from "@prisma/client";
import { resolve } from "path";
import { createDbClient } from "./db";
import { PolymarketClient } from "./polymarketClient";
import { envSchema } from "./types";

config({ path: resolve(__dirname, "../../../.env"), override: true });

const logger = pino({ name: "large-bet-pnl-updater" });

function toNumber(value: unknown): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? num : 0;
}

export async function updatePnl(): Promise<void> {
  const env = envSchema.parse(process.env);
  const db = createDbClient(env);
  const client = new PolymarketClient(env);

  const wallets = await db.walletProfile.findMany({
    select: { walletAddress: true }
  });

  let updates = 0;
  for (const wallet of wallets) {
    const positions = await client.fetchPositionsByWallet(wallet.walletAddress);
    const byCondition = new Map<string, { pnl: number; initialValue: number }>();
    for (const p of positions) {
      if (!p.conditionId) continue;
      const pnl = toNumber(p.realizedPnl) + toNumber(p.cashPnl);
      const initialValue = toNumber(p.initialValue);
      byCondition.set(p.conditionId, { pnl, initialValue });
    }

    const bets = await db.largeBet.findMany({
      where: { walletAddress: wallet.walletAddress },
      select: { id: true, conditionId: true }
    });

    for (const bet of bets) {
      const pos = byCondition.get(bet.conditionId);
      if (!pos) continue;
      const percentReturn = pos.initialValue > 0 ? (pos.pnl / pos.initialValue) * 100 : null;
      await db.largeBet.update({
        where: { id: bet.id },
        data: {
          pnl: pos.pnl,
          percentReturn: percentReturn == null ? null : new Prisma.Decimal(percentReturn)
        }
      });
      updates += 1;
    }
  }

  logger.info({ updates }, "pnl update completed");
}

if (require.main === module) {
  updatePnl().catch((error) => {
    logger.error({ err: error }, "pnl update failed");
    process.exit(1);
  });
}
