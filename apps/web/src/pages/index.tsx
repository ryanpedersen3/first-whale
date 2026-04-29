import Link from "next/link";
import { useRouter } from "next/router";
import {
  computeResolvedTradePnl,
  formatDateTimeUtc,
  parseNumberLoose,
  shortAddress
} from "@first-whale/shared";
import { FilterAssistantChat } from "../components/FilterAssistantChat";
import type { GetServerSideProps } from "next";
import type { FormEvent, MouseEvent } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";
const GAMMA_BASE = process.env.POLYMARKET_GAMMA_API_BASE_URL ?? "https://gamma-api.polymarket.com";

const TRADES_PAGE_SIZE = 50;
/** Resolved = default (omit `tab` in URL). Active = second tab. */
type BetTab = "resolved" | "active" | "assistant";
type MarketCategory = "all" | "sports" | "politics" | "crypto" | "finance" | "world" | "pop-culture" | "science-tech" | "other";

/** URL `firstBet`: omitted → **yes** (first whale trade only). Also: all | no | unset (null in DB). */
type FirstBetFilter = "all" | "yes" | "no" | "unset";

function tabFromQuery(tabRaw: unknown): BetTab {
  const t = tabRaw ? String(tabRaw).toLowerCase() : "";
  if (t === "assistant") return "assistant";
  return t === "active" ? "active" : "resolved";
}

function firstBetFromQuery(raw: unknown): FirstBetFilter {
  const v = raw ? String(raw).toLowerCase() : "";
  if (v === "all") return "all";
  if (v === "yes" || v === "true" || v === "1") return "yes";
  if (v === "no" || v === "false" || v === "0") return "no";
  if (v === "unset" || v === "unknown" || v === "null") return "unset";
  return "yes";
}

function categoryFromQuery(raw: unknown): MarketCategory {
  const v = raw ? String(raw).toLowerCase() : "";
  if (v === "sports" || v === "politics" || v === "crypto" || v === "finance" || v === "world" || v === "pop-culture" || v === "science-tech" || v === "other") {
    return v;
  }
  return "all";
}

function buildHomeQuery(parts: {
  from?: string | null;
  to?: string | null;
  tab: BetTab;
  page?: number;
  firstBet?: FirstBetFilter;
  category?: MarketCategory;
}): Record<string, string> {
  const q: Record<string, string> = {};
  if (parts.from) q.from = parts.from;
  if (parts.to) q.to = parts.to;
  if (parts.tab === "active") q.tab = "active";
  if (parts.tab === "assistant") q.tab = "assistant";
  if (parts.page != null && parts.page > 1) q.page = String(parts.page);
  const fb = parts.firstBet ?? "yes";
  const category = parts.category ?? "all";
  if (fb === "no") q.firstBet = "no";
  else if (fb === "unset") q.firstBet = "unset";
  else if (fb === "all") q.firstBet = "all";
  if (category !== "all") q.category = category;
  /** `yes` is default: omit `firstBet` from URL */
  return q;
}

/** `true` / `false` = known from ingestor; otherwise we could not tell (not “yes”). */
function formatFirstBetCell(value: unknown): string {
  if (value === true) return "Yes";
  if (value === false) return "No";
  return "Unknown";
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

async function getTrades(
  rangeInput: { from?: string; to?: string; tab?: BetTab; page?: number; firstBet?: FirstBetFilter; category?: MarketCategory } = {}
) {
  if (rangeInput.tab === "assistant") {
    return { data: [], total: 0, summary: null };
  }
  const params = new URLSearchParams();
  params.set("page", String(rangeInput.page ?? 1));
  params.set("pageSize", String(TRADES_PAGE_SIZE));
  const apiStatus = rangeInput.tab === "active" ? "ACTIVE" : "RESOLVED";
  params.set("status", apiStatus);
  params.set("summary", "1");
  const fb = rangeInput.firstBet ?? "yes";
  if (fb === "yes") params.set("firstBet", "yes");
  else if (fb === "no") params.set("firstBet", "no");
  else if (fb === "unset") params.set("firstBet", "unset");
  else if (fb === "all") params.set("firstBet", "all");
  const category = rangeInput.category ?? "all";
  if (category !== "all") params.set("category", category);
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
  firstBet: FirstBetFilter;
  category: MarketCategory;
};

export const getServerSideProps: GetServerSideProps<HomeProps> = async (ctx) => {
  const from = ctx.query.from ? String(ctx.query.from).slice(0, 10) : null;
  const to = ctx.query.to ? String(ctx.query.to).slice(0, 10) : null;
  const page = Math.max(1, Number(ctx.query.page ?? 1) || 1);
  const tab = tabFromQuery(ctx.query.tab);
  const firstBet = firstBetFromQuery(ctx.query.firstBet);
  const category = categoryFromQuery(ctx.query.category);

  const emptyProps: HomeProps = {
    trades: [],
    tradesTotal: 0,
    page: 1,
    totalPages: 1,
    tradesSummary: null,
    from,
    to,
    tab,
    firstBet,
    category
  };

  try {
    const tradesResponse = await getTrades({
      from: from ?? undefined,
      to: to ?? undefined,
      tab,
      page,
      firstBet,
      category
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
      props: { trades, tradesTotal, page, totalPages, tradesSummary, from, to, tab, firstBet, category }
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
  const router = useRouter();
  const trades = Array.isArray(props.trades) ? props.trades : [];
  const tradesTotal = Number.isFinite(props.tradesTotal) ? props.tradesTotal : 0;
  const page = Number.isFinite(props.page) ? props.page : 1;
  const totalPages = Number.isFinite(props.totalPages) ? props.totalPages : 1;
  const tradesSummary = props.tradesSummary;
  const from = props.from ?? null;
  const to = props.to ?? null;
  const tab: BetTab = props.tab ?? "resolved";
  const firstBet: FirstBetFilter = props.firstBet ?? "yes";
  const category: MarketCategory = props.category ?? "all";
  const tradeCountFiltered = tradesSummary?.tradeCount ?? tradesTotal;
  const largestFiltered = tradesSummary?.largestNotional ?? maxNotional(trades);
  const combinedPnl = tradesSummary?.combinedPnl ?? null;
  const combinedReturnPct = tradesSummary?.combinedReturnPct ?? null;
  const hasRange = Boolean(from || to);
  /** Default filter is first-whale-only (`yes`); surface banner when user chose something else. */
  const hasNonDefaultFirstBetFilter = firstBet !== "yes";
  const hasNonDefaultCategoryFilter = category !== "all";
  const showClearFilters = hasRange || hasNonDefaultFirstBetFilter || hasNonDefaultCategoryFilter;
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
  const onFilterSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const nextFromRaw = String(formData.get("from") ?? "").trim();
    const nextToRaw = String(formData.get("to") ?? "").trim();
    const nextFrom = nextFromRaw.length > 0 ? nextFromRaw : null;
    const nextTo = nextToRaw.length > 0 ? nextToRaw : null;
    const nextFirstBet = firstBetFromQuery(formData.get("firstBet"));
    const nextCategory = categoryFromQuery(formData.get("category"));
    void router.push(
      {
        pathname: "/",
        query: buildHomeQuery({ from: nextFrom, to: nextTo, tab, page: 1, firstBet: nextFirstBet, category: nextCategory })
      },
      undefined,
      { scroll: false }
    );
  };

  return (
    <main className="mx-auto max-w-7xl px-6 py-10">
      <section className="rounded-2xl border border-zinc-800/80 bg-zinc-900/60 p-8 backdrop-blur">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-300">First Whale</p>
        <h1 className="mt-3 text-4xl font-semibold leading-tight text-emerald-400 md:text-5xl">
          Track first-time Polymarket whale bets over $10k
        </h1>
        <p className="mt-4 max-w-3xl text-zinc-300">
          Live wallet-level intelligence for first observed Polymarket bets crossing the whale threshold.
        </p>
      </section>

      <section className="mt-6 rounded-2xl border border-zinc-800/80 bg-zinc-900/60 p-5 backdrop-blur">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-300">Date range (past alerts)</h2>
        <p className="mt-1 text-sm text-zinc-400">
          Detection time is in <span className="text-zinc-200">UTC</span>. Inclusive of both dates. Leave both empty
          to load the most recent first-whale alerts.
        </p>
        {(rangeSummary || hasNonDefaultFirstBetFilter || hasNonDefaultCategoryFilter) && (
          <p className="mt-2 text-sm text-emerald-200/90">
            Active filter:
            {rangeSummary ? <> {rangeSummary}</> : null}
            {hasNonDefaultFirstBetFilter ? (
              <>
                {rangeSummary ? "; " : " "}
                first whale bet:{" "}
                {firstBet === "all"
                  ? "all trades (not limited to first whale)"
                  : firstBet === "no"
                    ? "not first whale trade only"
                    : "unknown flag only"}
              </>
            ) : null}
            {hasNonDefaultCategoryFilter ? (
              <>
                {rangeSummary || hasNonDefaultFirstBetFilter ? "; " : " "}
                category: {category}
              </>
            ) : null}
          </p>
        )}
        <div className="mt-5 flex flex-wrap gap-2 border-b border-zinc-800/90 pb-px">
          <Link
            href={{ pathname: "/", query: buildHomeQuery({ from, to, tab: "resolved", page: 1, firstBet, category }) }}
            className={
              tab === "resolved"
                ? "rounded-t-md border border-b-0 border-emerald-800/80 bg-zinc-900/90 px-4 py-2 text-sm font-semibold text-emerald-200"
                : "rounded-t-md border border-transparent px-4 py-2 text-sm text-zinc-400 hover:text-zinc-200"
            }
          >
            Resolved bets
          </Link>
          <Link
            href={{ pathname: "/", query: buildHomeQuery({ from, to, tab: "active", page: 1, firstBet, category }) }}
            className={
              tab === "active"
                ? "rounded-t-md border border-b-0 border-emerald-800/80 bg-zinc-900/90 px-4 py-2 text-sm font-semibold text-emerald-200"
                : "rounded-t-md border border-transparent px-4 py-2 text-sm text-zinc-400 hover:text-zinc-200"
            }
          >
            Active bets
          </Link>
          <Link
            href={{ pathname: "/", query: buildHomeQuery({ from, to, tab: "assistant", page: 1, firstBet, category }) }}
            className={
              tab === "assistant"
                ? "rounded-t-md border border-b-0 border-emerald-800/80 bg-zinc-900/90 px-4 py-2 text-sm font-semibold text-emerald-200"
                : "rounded-t-md border border-transparent px-4 py-2 text-sm text-zinc-400 hover:text-zinc-200"
            }
          >
            Assistant
          </Link>
        </div>

        <form
          method="get"
          action="/"
          onSubmit={onFilterSubmit}
          className="mt-4 flex max-w-3xl flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
        >
          {tab === "active" || tab === "assistant" ? <input type="hidden" name="tab" value={tab} /> : null}
          <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs text-zinc-400">
            From
            <input
              name="from"
              type="date"
              defaultValue={from ?? ""}
              className="date-input rounded-md border border-zinc-600 bg-zinc-950/80 px-2 py-2 text-sm text-zinc-100"
              onClick={openDatePicker}
            />
          </label>
          <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs text-zinc-400">
            To
            <input
              name="to"
              type="date"
              defaultValue={to ?? ""}
              className="date-input rounded-md border border-zinc-600 bg-zinc-950/80 px-2 py-2 text-sm text-zinc-100"
              onClick={openDatePicker}
            />
          </label>
          <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs text-zinc-400">
            First whale bet
            <select
              name="firstBet"
              defaultValue={firstBet}
              className="rounded-md border border-zinc-600 bg-zinc-950/80 px-2 py-2 text-sm text-zinc-100"
            >
              <option value="yes">First whale trade</option>
              <option value="all">All trades</option>
              <option value="no">Not first whale trade</option>
              <option value="unset">Unknown in database</option>
            </select>
          </label>
          <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs text-zinc-400">
            Category
            <select
              name="category"
              defaultValue={category}
              className="rounded-md border border-zinc-600 bg-zinc-950/80 px-2 py-2 text-sm text-zinc-100"
            >
              <option value="all">All categories</option>
              <option value="sports">Sports</option>
              <option value="politics">Politics</option>
              <option value="crypto">Crypto</option>
              <option value="finance">Finance</option>
              <option value="world">World</option>
              <option value="pop-culture">Pop culture</option>
              <option value="science-tech">Science & tech</option>
              <option value="other">Other</option>
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              Apply
            </button>
            {showClearFilters ? (
              <Link
                href={{ pathname: "/", query: buildHomeQuery({ tab, page: 1, category: "all" }) }}
                className="inline-flex items-center justify-center rounded-md border border-zinc-600 px-4 py-2 text-sm text-zinc-200 hover:bg-zinc-800"
              >
                Clear filters
              </Link>
            ) : null}
          </div>
        </form>

      </section>

      {tab === "assistant" ? (
        <div className="mt-6 rounded-2xl border border-zinc-800/80 bg-zinc-900/70 p-4 backdrop-blur">
          <FilterAssistantChat apiBase={API_BASE} filterContext={{ tab, firstBet, category, from, to }} />
        </div>
      ) : (
        <>
          <div
            className={`mt-6 grid grid-cols-1 gap-4 ${tab === "resolved" ? "md:grid-cols-4" : "md:grid-cols-2"}`}
          >
            <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/70 p-4">
              <div className="text-xs uppercase tracking-wide text-zinc-400">Trades</div>
              <div className="mt-2 text-2xl font-semibold">{tradeCountFiltered}</div>
            </div>
            <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/70 p-4">
              <div className="text-xs uppercase tracking-wide text-zinc-400">
                {hasRange ? "Largest notional (range)" : "Largest notional (filter)"}
              </div>
              <div className="mt-2 text-2xl font-semibold">${largestFiltered}</div>
            </div>
            {tab === "resolved" ? (
              <>
                <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/70 p-4">
                  <div className="text-xs uppercase tracking-wide text-zinc-400">Combined PnL (filter)</div>
                  <div className="mt-2 text-2xl font-semibold">{formatWonLost(combinedPnl)}</div>
                </div>
                <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/70 p-4">
                  <div className="text-xs uppercase tracking-wide text-zinc-400">Combined % return (filter)</div>
                  <div className="mt-2 text-2xl font-semibold">{formatPercent(combinedReturnPct)}</div>
                </div>
              </>
            ) : null}
          </div>

          <div className="mt-8 overflow-x-auto rounded-2xl border border-zinc-800/80 bg-zinc-900/70 p-4 backdrop-blur">
            {trades.length === 0 ? (
              <p className="text-sm text-zinc-400">
                No trades in this range. Widen the dates or clear the filter to see activity.
              </p>
            ) : (
              <>
                <table className="w-full text-left text-sm text-zinc-200">
                <thead>
                  <tr className="text-xs uppercase tracking-wide text-zinc-400">
                    <th className="pb-3 pr-3">Timestamp</th>
                    <th className="border-l border-zinc-800/80 pb-3 px-3">Wallet</th>
                    <th className="border-l border-zinc-800/80 pb-3 px-3">First whale bet</th>
                    <th className="border-l border-zinc-800/80 pb-3 px-3">Market</th>
                    <th className="border-l border-zinc-800/80 pb-3 px-3">Side/Outcome</th>
                    <th className="border-l border-zinc-800/80 pb-3 px-3">Notional</th>
                    {tab === "resolved" ? (
                      <>
                        <th className="border-l border-zinc-800/80 pb-3 px-3">PnL</th>
                        <th className="border-l border-zinc-800/80 pb-3 px-3">% Return</th>
                      </>
                    ) : null}
                    <th className="border-l border-zinc-800/80 pb-3 pl-3">Tx</th>
                  </tr>
                </thead>
                <tbody>
                  {trades.map((trade) => (
                    <tr key={trade.id} className="border-t border-zinc-800/80">
                      <td className="py-3 pr-3">{formatDateTimeUtc(String(trade.timestamp))}</td>
                      <td className="border-l border-zinc-800/80 px-3 py-3">
                        <Link
                          href={
                            walletQuery
                              ? { pathname: `/wallet/${trade.walletAddress}`, query: walletQuery }
                              : `/wallet/${trade.walletAddress}`
                          }
                          className="text-emerald-300 hover:text-emerald-200"
                        >
                          {shortAddress(String(trade.walletAddress))}
                        </Link>
                      </td>
                      <td className="border-l border-zinc-800/80 px-3 py-3 text-zinc-300">{formatFirstBetCell(trade.isFirstBet)}</td>
                      <td className="border-l border-zinc-800/80 px-3 py-3">{trade.marketTitle ?? trade.marketSlug ?? "Unknown market"}</td>
                      <td className="border-l border-zinc-800/80 px-3 py-3">
                        {trade.side ?? "N/A"} / {trade.outcome ?? "N/A"}
                      </td>
                      <td className="border-l border-zinc-800/80 px-3 py-3 font-semibold text-emerald-200">${String(trade.notional ?? "N/A")}</td>
                      {tab === "resolved" ? (
                        <>
                          <td className="border-l border-zinc-800/80 px-3 py-3">{formatWonLost(parseNumber(trade.wonLost))}</td>
                          <td className="border-l border-zinc-800/80 px-3 py-3">{formatPercent(parseNumber(trade.returnPct))}</td>
                        </>
                      ) : null}
                      <td className="border-l border-zinc-800/80 pl-3 py-3">
                        {trade.transactionHash ? (
                          <a
                            href={`https://polygonscan.com/tx/${trade.transactionHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-emerald-300 hover:text-emerald-200"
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
                <div className="mt-4 flex items-center justify-between text-sm text-zinc-300">
                  <span>
                    Page {page} of {totalPages} ({tradesTotal} total trades)
                  </span>
                  <div className="flex gap-2">
                    {page > 1 ? (
                      <Link
                        href={{
                          pathname: "/",
                          query: buildHomeQuery({ from, to, tab, page: page - 1, firstBet, category })
                        }}
                        className="rounded-md border border-zinc-700 px-3 py-1.5 hover:bg-zinc-800"
                      >
                        Previous
                      </Link>
                    ) : (
                      <span className="rounded-md border border-zinc-800 px-3 py-1.5 text-zinc-500">Previous</span>
                    )}
                    {page < totalPages ? (
                      <Link
                        href={{
                          pathname: "/",
                          query: buildHomeQuery({ from, to, tab, page: page + 1, firstBet, category })
                        }}
                        className="rounded-md border border-zinc-700 px-3 py-1.5 hover:bg-zinc-800"
                      >
                        Next
                      </Link>
                    ) : (
                      <span className="rounded-md border border-zinc-800 px-3 py-1.5 text-zinc-500">Next</span>
                    )}
                  </div>
                </div>
            </>
          )}
          </div>
        </>
      )}
      <div className="mt-6 flex gap-4 text-sm">
        <Link href="/admin" className="rounded-md border border-emerald-800/70 px-3 py-2 text-emerald-200 hover:bg-zinc-800">
          Admin
        </Link>
      </div>
    </main>
  );
}
