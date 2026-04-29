import OpenAI from "openai";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import type { AppEnv } from "@first-whale/shared";
import { computeResolvedTradePnl, parseNumberLoose } from "@first-whale/shared";
import { prisma } from "@first-whale/db";
import type { Prisma } from "@prisma/client";
import { logger } from "./logger";
import { categorizeMarketTitle, matchesCategory, parseCategory } from "./marketCategory";

const chatBodySchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(16000)
      })
    )
    .min(1)
    .max(40),
  filterContext: z
    .object({
      tab: z.enum(["resolved", "active", "assistant"]),
      firstBet: z.enum(["all", "yes", "no", "unset"]),
      category: z.enum(["all", "sports", "politics", "crypto", "finance", "world", "pop-culture", "science-tech", "other"]).optional(),
      from: z.string().nullable().optional(),
      to: z.string().nullable().optional()
    })
    .optional()
});

type FilterContext = z.infer<typeof chatBodySchema>["filterContext"];

function monthKeyUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function buildWhere(filterContext?: FilterContext): Prisma.LargeBetWhereInput {
  if (!filterContext) return {};
  const where: Prisma.LargeBetWhereInput = {};
  if (filterContext.firstBet === "yes") where.isFirstBet = true;
  else if (filterContext.firstBet === "no") where.isFirstBet = false;
  else if (filterContext.firstBet === "unset") where.isFirstBet = null;

  const gte = filterContext.from ? new Date(`${filterContext.from}T00:00:00.000Z`) : undefined;
  const lte = filterContext.to ? new Date(`${filterContext.to}T23:59:59.999Z`) : undefined;
  if (gte || lte) where.tradeTimestamp = { ...(gte ? { gte } : {}), ...(lte ? { lte } : {}) };
  return where;
}

const queryTradesToolInputSchema = z.object({
  category: z.enum(["all", "sports", "politics", "crypto", "finance", "world", "pop-culture", "science-tech", "other"]).optional(),
  status: z.enum(["all", "resolved", "active"]).default("all"),
  firstBet: z.enum(["all", "yes", "no", "unset"]).optional(),
  groupBy: z.enum(["market", "month", "trade"]).default("market"),
  limit: z.coerce.number().int().min(1).max(200).default(50)
});

async function runQueryTradesTool(argsRaw: unknown, filterContext?: FilterContext): Promise<Record<string, unknown>> {
  const args = queryTradesToolInputSchema.safeParse(argsRaw);
  if (!args.success) {
    return { ok: false, message: "Invalid query_trades arguments", issues: args.error.issues };
  }
  const input = args.data;
  const where = buildWhere(filterContext);
  if (input.firstBet) {
    if (input.firstBet === "yes") where.isFirstBet = true;
    else if (input.firstBet === "no") where.isFirstBet = false;
    else if (input.firstBet === "unset") where.isFirstBet = null;
  }
  const rows = await prisma.largeBet.findMany({
    where,
    select: {
      marketTitle: true,
      tradeTimestamp: true,
      notional: true,
      tradeSize: true,
      isFirstBet: true,
      rawTrade: true,
      market: { select: { resolved: true, winningOutcome: true } }
    },
    orderBy: { tradeTimestamp: "desc" },
    take: 5000
  });

  const category = parseCategory(input.category ?? filterContext?.category ?? "all");
  const filtered = rows.filter((r) => {
    if (!matchesCategory(r.marketTitle, category)) return false;
    if (input.status === "resolved" && !r.market.resolved) return false;
    if (input.status === "active" && r.market.resolved) return false;
    return true;
  });

  if (input.groupBy === "trade") {
    return {
      ok: true,
      total: filtered.length,
      category,
      trades: filtered.slice(0, input.limit).map((r) => ({
        timestamp: r.tradeTimestamp.toISOString(),
        market: r.marketTitle,
        category: categorizeMarketTitle(r.marketTitle),
        notional: Number(r.notional),
        resolved: r.market.resolved,
        firstBet: r.isFirstBet
      }))
    };
  }

  if (input.groupBy === "month") {
    const byMonth = new Map<string, { trades: number; notional: number; pnl: number }>();
    for (const r of filtered) {
      const k = monthKeyUtc(r.tradeTimestamp);
      const cur = byMonth.get(k) ?? { trades: 0, notional: 0, pnl: 0 };
      cur.trades += 1;
      cur.notional += Number(r.notional);
      if (r.market.resolved) {
        const raw = (r.rawTrade ?? {}) as Record<string, unknown>;
        const side = typeof raw.side === "string" ? raw.side : undefined;
        const outcome = typeof raw.outcome === "string" ? raw.outcome : undefined;
        const pnl = computeResolvedTradePnl(
          { side, outcome, notional: r.notional, size: raw.size ?? r.tradeSize },
          r.market.winningOutcome ?? undefined
        );
        cur.pnl += pnl ?? 0;
      }
      byMonth.set(k, cur);
    }
    return {
      ok: true,
      total: filtered.length,
      category,
      months: Array.from(byMonth.entries())
        .map(([month, v]) => ({ month, trades: v.trades, notional: Number(v.notional.toFixed(2)), pnl: Number(v.pnl.toFixed(2)) }))
        .sort((a, b) => a.month.localeCompare(b.month))
        .slice(0, input.limit)
    };
  }

  const byMarket = new Map<string, { trades: number; notional: number; pnl: number }>();
  for (const r of filtered) {
    const market = r.marketTitle || "Unknown market";
    const cur = byMarket.get(market) ?? { trades: 0, notional: 0, pnl: 0 };
    cur.trades += 1;
    cur.notional += Number(r.notional);
    if (r.market.resolved) {
      const raw = (r.rawTrade ?? {}) as Record<string, unknown>;
      const side = typeof raw.side === "string" ? raw.side : undefined;
      const outcome = typeof raw.outcome === "string" ? raw.outcome : undefined;
      const pnl = computeResolvedTradePnl(
        { side, outcome, notional: r.notional, size: raw.size ?? r.tradeSize },
        r.market.winningOutcome ?? undefined
      );
      cur.pnl += pnl ?? 0;
    }
    byMarket.set(market, cur);
  }
  return {
    ok: true,
    total: filtered.length,
    category,
    markets: Array.from(byMarket.entries())
      .map(([market, v]) => ({
        market,
        category: categorizeMarketTitle(market),
        trades: v.trades,
        notional: Number(v.notional.toFixed(2)),
        pnl: Number(v.pnl.toFixed(2))
      }))
      .sort((a, b) => b.trades - a.trades)
      .slice(0, input.limit)
  };
}

async function buildAnalyticsContext(filterContext?: FilterContext): Promise<string> {
  const where = buildWhere(filterContext);
  const category = parseCategory(filterContext?.category ?? "all");
  const rows = await prisma.largeBet.findMany({
    where,
    select: {
      marketTitle: true,
      tradeTimestamp: true,
      notional: true,
      tradeSize: true,
      pnl: true,
      isFirstBet: true,
      rawTrade: true,
      market: { select: { resolved: true, winningOutcome: true } }
    }
  });

  let totalTrades = 0;
  let resolvedTrades = 0;
  let activeTrades = 0;
  let combinedResolvedPnl = 0;
  const resolvedPnlByMonth = new Map<string, number>();
  const resolvedTradesByMonth = new Map<string, number>();
  let firstTimeResolvedTrades = 0;
  let firstTimeCombinedResolvedPnl = 0;
  const firstTimeResolvedPnlByMonth = new Map<string, number>();
  const firstTimeResolvedTradesByMonth = new Map<string, number>();
  const resolvedByMarket = new Map<string, { pnl: number; trades: number }>();
  const firstTimeResolvedByMarket = new Map<string, { pnl: number; trades: number }>();

  for (const row of rows) {
    if (!matchesCategory(row.marketTitle, category)) continue;
    totalTrades += 1;
    if (row.market.resolved) {
      resolvedTrades += 1;
      const raw = (row.rawTrade ?? {}) as Record<string, unknown>;
      const side = typeof raw.side === "string" ? raw.side : undefined;
      const outcome = typeof raw.outcome === "string" ? raw.outcome : undefined;
      const size = raw.size ?? row.tradeSize;
      const marketKey = row.marketTitle && row.marketTitle.trim().length > 0 ? row.marketTitle.trim() : "Unknown market";
      const pnlComputed = computeResolvedTradePnl(
        { side, outcome, notional: row.notional, size },
        row.market.winningOutcome ?? undefined
      );
      const pnlFallback = parseNumberLoose(row.pnl);
      const pnl = pnlComputed ?? pnlFallback ?? 0;
      combinedResolvedPnl += Number.isFinite(pnl) ? pnl : 0;
      const k = monthKeyUtc(row.tradeTimestamp);
      resolvedPnlByMonth.set(k, (resolvedPnlByMonth.get(k) ?? 0) + (Number.isFinite(pnl) ? pnl : 0));
      resolvedTradesByMonth.set(k, (resolvedTradesByMonth.get(k) ?? 0) + 1);
      {
        const cur = resolvedByMarket.get(marketKey) ?? { pnl: 0, trades: 0 };
        cur.pnl += Number.isFinite(pnl) ? pnl : 0;
        cur.trades += 1;
        resolvedByMarket.set(marketKey, cur);
      }
      if (row.isFirstBet === true) {
        firstTimeResolvedTrades += 1;
        firstTimeCombinedResolvedPnl += Number.isFinite(pnl) ? pnl : 0;
        firstTimeResolvedPnlByMonth.set(k, (firstTimeResolvedPnlByMonth.get(k) ?? 0) + (Number.isFinite(pnl) ? pnl : 0));
        firstTimeResolvedTradesByMonth.set(k, (firstTimeResolvedTradesByMonth.get(k) ?? 0) + 1);
        {
          const cur = firstTimeResolvedByMarket.get(marketKey) ?? { pnl: 0, trades: 0 };
          cur.pnl += Number.isFinite(pnl) ? pnl : 0;
          cur.trades += 1;
          firstTimeResolvedByMarket.set(marketKey, cur);
        }
      }
    } else {
      activeTrades += 1;
    }
  }

  const monthly = Array.from(resolvedPnlByMonth.entries())
    .map(([month, pnl]) => ({
      month,
      pnl: Number(pnl.toFixed(2)),
      trades: resolvedTradesByMonth.get(month) ?? 0
    }))
    .sort((a, b) => a.month.localeCompare(b.month));
  const topMonthly = [...monthly].sort((a, b) => b.pnl - a.pnl).slice(0, 6);
  const firstTimeMonthly = Array.from(firstTimeResolvedPnlByMonth.entries())
    .map(([month, pnl]) => ({
      month,
      pnl: Number(pnl.toFixed(2)),
      trades: firstTimeResolvedTradesByMonth.get(month) ?? 0
    }))
    .sort((a, b) => a.month.localeCompare(b.month));
  const firstTimeTopMonthly = [...firstTimeMonthly].sort((a, b) => b.pnl - a.pnl).slice(0, 6);
  const topMarketsByPnl = Array.from(resolvedByMarket.entries())
    .map(([market, stats]) => ({
      market,
      pnl: Number(stats.pnl.toFixed(2)),
      trades: stats.trades
    }))
    .sort((a, b) => b.pnl - a.pnl)
    .slice(0, 20);
  const topMarketsByTrades = [...topMarketsByPnl]
    .sort((a, b) => b.trades - a.trades)
    .slice(0, 20);
  const firstTimeTopMarketsByPnl = Array.from(firstTimeResolvedByMarket.entries())
    .map(([market, stats]) => ({
      market,
      pnl: Number(stats.pnl.toFixed(2)),
      trades: stats.trades
    }))
    .sort((a, b) => b.pnl - a.pnl)
    .slice(0, 20);
  const firstTimeTopMarketsByTrades = [...firstTimeTopMarketsByPnl]
    .sort((a, b) => b.trades - a.trades)
    .slice(0, 20);

  return JSON.stringify(
    {
      generatedAtUtc: new Date().toISOString(),
      category,
      appliedFilterContext: filterContext ?? null,
      totals: {
        totalTrades,
        resolvedTrades,
        activeTrades,
        combinedResolvedPnl: Number(combinedResolvedPnl.toFixed(2))
      },
      firstTimeBets: {
        resolvedTrades: firstTimeResolvedTrades,
        combinedResolvedPnl: Number(firstTimeCombinedResolvedPnl.toFixed(2)),
        resolvedPnlByMonth: firstTimeMonthly,
        topMonthsByPnl: firstTimeTopMonthly,
        topMarketsByPnl: firstTimeTopMarketsByPnl,
        topMarketsByTrades: firstTimeTopMarketsByTrades
      },
      resolvedPnlByMonth: monthly,
      topMonthsByPnl: topMonthly,
      topMarketsByPnl,
      topMarketsByTrades
    },
    null,
    2
  );
}

export function registerChatRoutes(app: Express, env: AppEnv): void {
  app.post("/api/chat", async (req: Request, res: Response) => {
    const parsed = chatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: "Invalid request body" });
      return;
    }

    const apiKey = env.OPENAI_API_KEY?.trim();
    if (!apiKey) {
      res.status(503).json({
        message:
          "Chat is not configured. Add OPENAI_API_KEY to your server .env (same key style as WeatherBet / OpenAI)."
      });
      return;
    }

    const openai = new OpenAI({ apiKey });
    const { messages, filterContext } = parsed.data;

    const analyticsContext = await buildAnalyticsContext(filterContext);

    const systemParts = [
      "You are a concise assistant for First Whale, a dashboard that tracks large Polymarket trades and highlights wallets whose first observed whale-sized bet is flagged.",
      "Help users understand: UTC date filters, Resolved vs Active tabs, the First whale bet filter (first whale trade vs all trades vs unknown), PnL and percent return on resolved markets.",
      "Use the analytics JSON provided below as your source of truth for quantitative answers. If a value is missing from that JSON, say it is unavailable.",
      "For questions about first-time bets, use analytics.firstTimeBets.* (especially firstTimeBets.resolvedPnlByMonth and firstTimeBets.topMonthsByPnl).",
      "For market categorization, use analytics.topMarketsByPnl / analytics.topMarketsByTrades (or firstTimeBets equivalents) and list market names with counts/PnL.",
      "If the user asks for raw data pulls (e.g. sports bets), call the query_trades tool."
    ];
    if (filterContext) {
      systemParts.push(
        `Current UI filters — tab: ${filterContext.tab}; first whale bet: ${filterContext.firstBet}; from date: ${filterContext.from ?? "(none)"}; to date: ${filterContext.to ?? "(none)"}.`
      );
    }
    systemParts.push(`Analytics JSON:\n${analyticsContext}`);

    try {
      const baseMessages = [
        { role: "system" as const, content: systemParts.join("\n") },
        ...messages.map((m) => ({ role: m.role as "user" | "assistant", content: m.content }))
      ];
      const completion = await openai.chat.completions.create({
        model: env.OPENAI_CHAT_MODEL,
        messages: baseMessages,
        tools: [
          {
            type: "function",
            function: {
              name: "query_trades",
              description:
                "Query live trade data and return aggregated or trade-level results by market/month/category/first-bet/status.",
              parameters: {
                type: "object",
                properties: {
                  category: { type: "string", enum: ["all", "sports", "politics", "crypto", "finance", "world", "pop-culture", "science-tech", "other"] },
                  status: { type: "string", enum: ["all", "resolved", "active"] },
                  firstBet: { type: "string", enum: ["all", "yes", "no", "unset"] },
                  groupBy: { type: "string", enum: ["market", "month", "trade"] },
                  limit: { type: "number" }
                }
              }
            }
          }
        ],
        tool_choice: "auto",
        max_tokens: 1024,
        temperature: 0.55
      });
      const first = completion.choices[0]?.message;
      if (first?.tool_calls && first.tool_calls.length > 0) {
        const toolMessages: Array<{ role: "tool"; tool_call_id: string; content: string }> = [];
        for (const call of first.tool_calls) {
          if (call.type !== "function" || call.function.name !== "query_trades") continue;
          let args: unknown = {};
          try {
            args = JSON.parse(call.function.arguments || "{}");
          } catch {
            args = {};
          }
          const result = await runQueryTradesTool(args, filterContext);
          toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        }
        const second = await openai.chat.completions.create({
          model: env.OPENAI_CHAT_MODEL,
          messages: [...baseMessages, first, ...toolMessages],
          max_tokens: 1024,
          temperature: 0.45
        });
        res.json({ message: second.choices[0]?.message?.content ?? "" });
        return;
      }
      res.json({ message: first?.content ?? "" });
    } catch (err) {
      logger.error({ err }, "openai chat failed");
      res.status(502).json({
        message: err instanceof Error ? err.message : "OpenAI request failed"
      });
    }
  });
}
