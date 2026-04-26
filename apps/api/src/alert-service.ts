import type { PrismaClient } from "@prisma/client";

type AlertQuery = {
  page: number;
  pageSize: number;
  minNotional?: number;
  market?: string;
  side?: string;
  fromDate?: Date;
  toDate?: Date;
};

export class AlertService {
  constructor(private readonly prisma: PrismaClient) {}

  async listAlerts(query: AlertQuery) {
    const page = Math.max(1, Number.isFinite(query.page) ? query.page : 1);
    const pageSize = Math.max(1, Math.min(500, Number.isFinite(query.pageSize) ? query.pageSize : 25));
    const where: Record<string, unknown> = {
      status: "ACTIVE"
    };
    if (query.minNotional) {
      where.notional = { gte: query.minNotional };
    }
    if (query.fromDate || query.toDate) {
      where.detectedAt = {
        ...(query.fromDate ? { gte: query.fromDate } : {}),
        ...(query.toDate ? { lte: query.toDate } : {})
      };
    }

    return this.prisma.whaleAlert.findMany({
      where: {
        ...where,
        trade: {
          ...(query.market ? { marketTitle: { contains: query.market, mode: "insensitive" } } : {}),
          ...(query.side ? { side: query.side.toUpperCase() } : {})
        }
      },
      include: { trade: true, wallet: true },
      orderBy: { detectedAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize
    });
  }
}
