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
