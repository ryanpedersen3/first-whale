import { PrismaClient } from "@prisma/client";

declare global {
  // eslint-disable-next-line no-var
  var __firstWhalePrisma__: PrismaClient | undefined;
}

export const prisma =
  globalThis.__firstWhalePrisma__ ??
  new PrismaClient({
    log: ["error", "warn"]
  });

if (process.env.NODE_ENV !== "production") {
  globalThis.__firstWhalePrisma__ = prisma;
}
