import Link from "next/link";
import {
  computeResolvedTradePnl,
  formatDateTimeUtc,
  parseNumberLoose,
  shortAddress
} from "@first-whale/shared";
import type { GetServerSideProps } from "next";
import type { MouseEvent } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";
const GAMMA_BASE = process.env.POLYMARKET_GAMMA_API_BASE_URL ?? "https://gamma-api.polymarket.com";

const ALERTS_PAGE_SIZE = 200;
const TRADES_PAGE_SIZE = 50;
/** Resolved = default (omit `tab` in URL). Active = second tab. */
type BetTab = "resolved" | "active";

function tabFromQuery(tabRaw: unknown): BetTab {
  const t = tabRaw ? String(tabRaw).toLowerCase() : "";
  return t === "active" ? "active" : "resolved";
}

function buildHomeQuery(parts: {
  from?: string | null;
  to?: string | null;
  tab: BetTab;
  page?: number;
}): Record<string, string> {
  const q: Record<string, string> = {};
  if (parts.from) q.from = parts.from;
  if (parts.to) q.to = parts.to;
  if (parts.tab === "active") q.tab = "active";
  if (parts.page != null && parts.page > 1) q.page = String(parts.page);
  return q;
}

function openDatePicker(event: MouseEvent<HTMLInputElement>) {
  const input = event.currentTarget as HTMLInputElement & { showPicker?: () => void };
  if (!input.showPicker) return;
  try {
    input.showPicker();
  } catch {
    // Browser blocks picker when gesture requirements are not met.
  }
}

function buildAlertsUrl(options: { from?: string; to?: string; status?: "resolved" | "active" | "all"; pageSize?: number } = {}): string {
  const params = new URLSearchParams();
  params.set("page", "1");
  params.set("pageSize", String(options.pageSize ?? ALERTS_PAGE_SIZE));
  const apiStatus = options.status === "resolved" ? "INVALIDATED" : options.status === "all" ? "ALL" : "ACTIVE";
  params.set("status", apiStatus);
  if (options.from) {
    params.set("fromDate", `${options.from}T00:00:00.000Z`);
  }
  if (options.to) {
    params.set("toDate", `${options.to}T23:59:59.999Z`);
  }
  return `${API_BASE}/api/alerts?${params.toString()}`;
}

async function getTrades(rangeInput: { from?: string; to?: string; tab?: BetTab; page?: number } = {}) {
  const params = new URLSearchParams();
  params.set("page", String(rangeInput.page ?? 1));
  params.set("pageSize", String(TRADES_PAGE_SIZE));
  const apiStatus = rangeInput.tab === "active" ? "ACTIVE" : "RESOLVED";
  params.set("status", apiStatus);
  params.set("summary", "1");
  if (rangeInput.from) {
    params.set("fromDate", `${rangeInput.from}T00:00:00.000Z`);
  }
  if (rangeInput.to) {
    params.set("toDate", `${rangeInput.to}T23:59:59.999Z`);
  }
  try {
    const res = await fetch(`${API_BASE}/api/trades?${params.toString()}`, { cache: "no-store" });
    if (!res.ok) return { data: [], total: 0, summary: null };
    const payload = (await res.json()) as {
      data?: Array<Record<string, any>>;
      total?: number;
      summary?: {
        tradeCount: number;
        combinedPnl: number | null;
        combinedReturnPct: number | null;
        largestNotional: string;
      };
    };
    return { data: payload.data ?? [], total: payload.total ?? 0, summary: payload.summary ?? null };
  } catch {
    return { data: [], total: 0, summary: null };
  }
}

function parseNumber(value: unknown): number | null {
  return parseNumberLoose(value);
}

function formatWonLost(value: number | null): string {
  if (value == null) return "N/A";
  const abs = Math.abs(value).toFixed(2);
  return value >= 0 ? `+$${abs}` : `-$${abs}`;
}

function computeReturnPct(trade: Record<string, any>, pnl: number | null): number | null {
  if (pnl == null) return null;
  const notional = parseNumberLoose(trade.notional);
  if (notional == null || notional === 0) return null;
  return (pnl / notional) * 100;
}

function formatPercent(value: number | null): string {
  if (value == null) return "N/A";
  const abs = Math.abs(value).toFixed(2);
  return value >= 0 ? `+${abs}%` : `-${abs}%`;
}

function inferWinningOutcome(outcomesRaw: unknown, pricesRaw: unknown): string | null {
  if (typeof outcomesRaw !== "string" || typeof pricesRaw !== "string") return null;
  try {
    const outcomes = JSON.parse(outcomesRaw) as unknown[];
    const prices = JSON.parse(pricesRaw) as unknown[];
    if (!Array.isArray(outcomes) || !Array.isArray(prices) || outcomes.length !== prices.length) return null;
    let bestIdx = -1;
    let bestPrice = -1;
    for (let i = 0; i < prices.length; i += 1) {
      const p = Number(prices[i]);
      if (Number.isFinite(p) && p > bestPrice) {
        bestPrice = p;
        bestIdx = i;
      }
    }
    if (bestIdx < 0 || bestPrice < 0.999) return null;
    const winner = outcomes[bestIdx];
    return typeof winner === "string" ? winner : null;
  } catch {
    return null;
  }
}

const GAMMA_FETCH_MS = 5000;

async function getResolvedOutcomeByCondition(conditionIds: string[]): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(conditionIds.filter(Boolean)));
  const result = new Map<string, string>();
  await Promise.all(
    uniqueIds.map(async (conditionId) => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), GAMMA_FETCH_MS);
        const res = await fetch(`${GAMMA_BASE}/markets/${conditionId}`, {
          cache: "no-store",
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) return;
        const payload = (await res.json()) as Record<string, unknown>;
        const winner = inferWinningOutcome(payload.outcomes, payload.outcomePrices);
        if (winner) result.set(conditionId, winner);
      } catch {
        // best-effort only (timeout, network, parse)
      }
    })
  );
  return result;
}

type TradesSummary = {
  tradeCount: number;
  combinedPnl: number | null;
  combinedReturnPct: number | null;
  largestNotional: string;
};

type HomeProps = {
  trades: Array<Record<string, any>>;
  tradesTotal: number;
  page: number;
  totalPages: number;
  /** Aggregates for the current date/tab filter (full result set, not one page). */
  tradesSummary: TradesSummary | null;
  /** YYYY-MM-DD from query, or null if unset */
  from: string | null;
  to: string | null;
  tab: BetTab;
};

export const getServerSideProps: GetServerSideProps<HomeProps> = async (ctx) => {
  const from = ctx.query.from ? String(ctx.query.from).slice(0, 10) : null;
  const to = ctx.query.to ? String(ctx.query.to).slice(0, 10) : null;
  const page = Math.max(1, Number(ctx.query.page ?? 1) || 1);
  const tab = tabFromQuery(ctx.query.tab);

  const emptyProps: HomeProps = {
    trades: [],
    tradesTotal: 0,
    page: 1,
    totalPages: 1,
    tradesSummary: null,
    from,
    to,
    tab
  };

  try {
    const tradesResponse = await getTrades({
      from: from ?? undefined,
      to: to ?? undefined,
      tab,
      page
    });
    const tradesRaw = tradesResponse.data;
    const tradesTotal = tradesResponse.total;
    const tradesSummary = tradesResponse.summary;
    const totalPages = Math.max(1, Math.ceil(tradesTotal / TRADES_PAGE_SIZE));

    let trades: Array<Record<string, any>>;
    if (tab === "active") {
      trades = tradesRaw.map((trade) => ({
        ...trade,
        wonLost: null,
        returnPct: null
      }));
    } else {
      /** Only hit Gamma for markets missing `winningOutcome` from our API (avoids dozens of SSR fetches and timeouts). */
      const conditionIdsForGamma = Array.from(
        new Set(
          tradesRaw
            .filter((t) => {
              const w = t.winningOutcome;
              return typeof w !== "string" || w.trim().length === 0;
            })
            .map((t) => String(t.conditionId ?? ""))
            .filter(Boolean)
        )
      );
      const resolvedOutcomeByCondition = await getResolvedOutcomeByCondition(conditionIdsForGamma);
      trades = tradesRaw.map((trade) => {
        const fromDb =
          typeof trade.winningOutcome === "string" && trade.winningOutcome.trim().length > 0
            ? trade.winningOutcome.trim()
            : undefined;
        const resolvedOutcome = fromDb ?? resolvedOutcomeByCondition.get(String(trade.conditionId ?? ""));
        const pnl = computeResolvedTradePnl(
          trade as { side?: string; outcome?: string; notional: unknown; size: unknown },
          resolvedOutcome
        );
        return {
          ...trade,
          wonLost: pnl,
          returnPct: computeReturnPct(trade, pnl)
        };
      });
    }
    return {
      props: { trades, tradesTotal, page, totalPages, tradesSummary, from, to, tab }
    };
  } catch (err) {
    console.error("home getServerSideProps failed", err);
    return { props: emptyProps };
  }
};

function maxNotional(items?: Array<Record<string, any>>): string {
  const safeItems = Array.isArray(items) ? items : [];
  if (safeItems.length === 0) return "0";
  return String(
    safeItems.reduce((max, a) => Math.max(max, Number(a.notional)), Number(safeItems[0].notional))
  );
}

export default function HomePage(props: HomeProps) {
  const trades = Array.isArray(props.trades) ? props.trades : [];
  const tradesTotal = Number.isFinite(props.tradesTotal) ? props.tradesTotal : 0;
  const page = Number.isFinite(props.page) ? props.page : 1;
  const totalPages = Number.isFinite(props.totalPages) ? props.totalPages : 1;
  const tradesSummary = props.tradesSummary;
  const from = props.from ?? null;
  const to = props.to ?? null;
  const tab: BetTab = props.tab ?? "resolved";
  const tradeCountFiltered = tradesSummary?.tradeCount ?? tradesTotal;
  const largestFiltered = tradesSummary?.largestNotional ?? maxNotional(trades);
  const combinedPnl = tradesSummary?.combinedPnl ?? null;
  const combinedReturnPct = tradesSummary?.combinedReturnPct ?? null;
  const hasRange = Boolean(from || to);
  const rangeSummary =
    from && to
      ? `${from} → ${to} (UTC, inclusive)`
      : from
        ? `from ${from} UTC`
        : to
          ? `through ${to} UTC`
          : null;
  const walletQuery =
    from || to
      ? ({ ...(from ? { from } : {}), ...(to ? { to } : {}) } as Record<string, string>)
      : null;

  return (
    <main className="mx-auto max-w-7xl px-6 py-10">
      <section className="rounded-2xl border border-slate-800/80 bg-slate-900/60 p-8 backdrop-blur">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">First Whale</p>
        <h1 className="mt-3 text-4xl font-semibold leading-tight md:text-5xl">
          Track first-time Polymarket whale bets over $10k
        </h1>
        <p className="mt-4 max-w-3xl text-slate-300">
          Live wallet-level intelligence for first observed Polymarket bets crossing the whale threshold.
        </p>
      </section>

      <section className="mt-6 rounded-2xl border border-slate-800/80 bg-slate-900/60 p-5 backdrop-blur">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-300">Date range (past alerts)</h2>
        <p className="mt-1 text-sm text-slate-400">
          Detection time is in <span className="text-slate-200">UTC</span>. Inclusive of both dates. Leave both empty
          to load the most recent first-whale alerts.
        </p>
        {rangeSummary && (
          <p className="mt-2 text-sm text-cyan-200/90">
            Active filter: {rangeSummary}
          </p>
        )}
        <div className="mt-5 flex flex-wrap gap-2 border-b border-slate-800/90 pb-px">
          <Link
            href={{ pathname: "/", query: buildHomeQuery({ from, to, tab: "resolved", page: 1 }) }}
            className={
              tab === "resolved"
                ? "rounded-t-md border border-b-0 border-slate-700 bg-slate-900/90 px-4 py-2 text-sm font-semibold text-cyan-200"
                : "rounded-t-md border border-transparent px-4 py-2 text-sm text-slate-400 hover:text-slate-200"
            }
          >
            Resolved bets
          </Link>
          <Link
            href={{ pathname: "/", query: buildHomeQuery({ from, to, tab: "active", page: 1 }) }}
            className={
              tab === "active"
                ? "rounded-t-md border border-b-0 border-slate-700 bg-slate-900/90 px-4 py-2 text-sm font-semibold text-cyan-200"
                : "rounded-t-md border border-transparent px-4 py-2 text-sm text-slate-400 hover:text-slate-200"
            }
          >
            Active bets
          </Link>
        </div>

        <form method="get" action="/" className="mt-4 flex max-w-3xl flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          {tab === "active" ? <input type="hidden" name="tab" value="active" /> : null}
          <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs text-slate-400">
            From
            <input
              name="from"
              type="date"
              defaultValue={from ?? ""}
              className="date-input rounded-md border border-slate-600 bg-slate-950/80 px-2 py-2 text-sm text-slate-100"
              onClick={openDatePicker}
            />
          </label>
          <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs text-slate-400">
            To
            <input
              name="to"
              type="date"
              defaultValue={to ?? ""}
              className="date-input rounded-md border border-slate-600 bg-slate-950/80 px-2 py-2 text-sm text-slate-100"
              onClick={openDatePicker}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className="rounded-md bg-cyan-600 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-500"
            >
              Apply
            </button>
            {hasRange ? (
              <Link
                href={tab === "active" ? { pathname: "/", query: { tab: "active" } } : "/"}
                className="inline-flex items-center justify-center rounded-md border border-slate-600 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
              >
                Clear
              </Link>
            ) : null}
          </div>
        </form>
      </section>

      <div
        className={`mt-6 grid grid-cols-1 gap-4 ${tab === "resolved" ? "md:grid-cols-4" : "md:grid-cols-2"}`}
      >
        <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">Trades</div>
          <div className="mt-2 text-2xl font-semibold">{tradeCountFiltered}</div>
        </div>
        <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">
            {hasRange ? "Largest notional (range)" : "Largest notional (filter)"}
          </div>
          <div className="mt-2 text-2xl font-semibold">${largestFiltered}</div>
        </div>
        {tab === "resolved" ? (
          <>
            <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-4">
              <div className="text-xs uppercase tracking-wide text-slate-400">Combined PnL (filter)</div>
              <div className="mt-2 text-2xl font-semibold">{formatWonLost(combinedPnl)}</div>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-4">
              <div className="text-xs uppercase tracking-wide text-slate-400">Combined % return (filter)</div>
              <div className="mt-2 text-2xl font-semibold">{formatPercent(combinedReturnPct)}</div>
            </div>
          </>
        ) : null}
      </div>

      <div className="mt-8 overflow-x-auto rounded-2xl border border-slate-800/80 bg-slate-900/70 p-4 backdrop-blur">
        {trades.length === 0 ? (
            <p className="text-sm text-slate-400">
              No trades in this range. Widen the dates or clear the filter to see activity.
            </p>
        ) : (
          <>
            <table className="w-full text-left text-sm text-slate-200">
                <thead>
                  <tr className="text-xs uppercase tracking-wide text-slate-400">
                    <th className="pb-3 pr-3">Timestamp</th>
                    <th className="border-l border-slate-800/80 pb-3 px-3">Wallet</th>
                    <th className="border-l border-slate-800/80 pb-3 px-3">Market</th>
                    <th className="border-l border-slate-800/80 pb-3 px-3">Side/Outcome</th>
                    <th className="border-l border-slate-800/80 pb-3 px-3">Notional</th>
                    {tab === "resolved" ? (
                      <>
                        <th className="border-l border-slate-800/80 pb-3 px-3">PnL</th>
                        <th className="border-l border-slate-800/80 pb-3 px-3">% Return</th>
                      </>
                    ) : null}
                    <th className="border-l border-slate-800/80 pb-3 pl-3">Tx</th>
                  </tr>
                </thead>
                <tbody>
                  {trades.map((trade) => (
                    <tr key={trade.id} className="border-t border-slate-800/80">
                      <td className="py-3 pr-3">{formatDateTimeUtc(String(trade.timestamp))}</td>
                      <td className="border-l border-slate-800/80 px-3 py-3">
                        <Link
                          href={
                            walletQuery
                              ? { pathname: `/wallet/${trade.walletAddress}`, query: walletQuery }
                              : `/wallet/${trade.walletAddress}`
                          }
                          className="text-cyan-300 hover:text-cyan-200"
                        >
                          {shortAddress(String(trade.walletAddress))}
                        </Link>
                      </td>
                      <td className="border-l border-slate-800/80 px-3 py-3">{trade.marketTitle ?? trade.marketSlug ?? "Unknown market"}</td>
                      <td className="border-l border-slate-800/80 px-3 py-3">
                        {trade.side ?? "N/A"} / {trade.outcome ?? "N/A"}
                      </td>
                      <td className="border-l border-slate-800/80 px-3 py-3 font-semibold text-cyan-200">${String(trade.notional ?? "N/A")}</td>
                      {tab === "resolved" ? (
                        <>
                          <td className="border-l border-slate-800/80 px-3 py-3">{formatWonLost(parseNumber(trade.wonLost))}</td>
                          <td className="border-l border-slate-800/80 px-3 py-3">{formatPercent(parseNumber(trade.returnPct))}</td>
                        </>
                      ) : null}
                      <td className="border-l border-slate-800/80 pl-3 py-3">
                        {trade.transactionHash ? (
                          <a
                            href={`https://polygonscan.com/tx/${trade.transactionHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-cyan-300 hover:text-cyan-200"
                          >
                            View
                          </a>
                        ) : (
                          "N/A"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            <div className="mt-4 flex items-center justify-between text-sm text-slate-300">
              <span>
                Page {page} of {totalPages} ({tradesTotal} total trades)
              </span>
              <div className="flex gap-2">
                {page > 1 ? (
                  <Link
                    href={{
                      pathname: "/",
                      query: buildHomeQuery({ from, to, tab, page: page - 1 })
                    }}
                    className="rounded-md border border-slate-700 px-3 py-1.5 hover:bg-slate-800"
                  >
                    Previous
                  </Link>
                ) : (
                  <span className="rounded-md border border-slate-800 px-3 py-1.5 text-slate-500">Previous</span>
                )}
                {page < totalPages ? (
                  <Link
                    href={{
                      pathname: "/",
                      query: buildHomeQuery({ from, to, tab, page: page + 1 })
                    }}
                    className="rounded-md border border-slate-700 px-3 py-1.5 hover:bg-slate-800"
                  >
                    Next
                  </Link>
                ) : (
                  <span className="rounded-md border border-slate-800 px-3 py-1.5 text-slate-500">Next</span>
                )}
              </div>
            </div>
          </>
        )}
      </div>
      <div className="mt-6 flex gap-4 text-sm">
        <Link href="/admin" className="rounded-md border border-slate-700 px-3 py-2 text-cyan-200 hover:bg-slate-800">
          Admin
        </Link>
      </div>
    </main>
  );
}
