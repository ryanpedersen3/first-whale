import Link from "next/link";
import { countDetectionsOnUtcDay, formatDateTimeUtc, shortAddress } from "@first-whale/shared";
import type { GetServerSideProps } from "next";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";

const ALERTS_PAGE_SIZE = 200;

function buildAlertsUrl(options: { from?: string; to?: string; pageSize?: number } = {}): string {
  const params = new URLSearchParams();
  params.set("page", "1");
  params.set("pageSize", String(options.pageSize ?? ALERTS_PAGE_SIZE));
  if (options.from) {
    params.set("fromDate", `${options.from}T00:00:00.000Z`);
  }
  if (options.to) {
    params.set("toDate", `${options.to}T23:59:59.999Z`);
  }
  return `${API_BASE}/api/alerts?${params.toString()}`;
}

/** Sample for “alerts today” stat (not date-filtered). */
async function getAlertsForStats() {
  const res = await fetch(buildAlertsUrl({ pageSize: 500 }), { cache: "no-store" });
  if (!res.ok) return [];
  const payload = (await res.json()) as { data?: Array<Record<string, any>> };
  return payload.data ?? [];
}

async function getAlerts(rangeInput: { from?: string; to?: string } = {}) {
  const res = await fetch(buildAlertsUrl(rangeInput), { cache: "no-store" });
  if (!res.ok) return [];
  const payload = (await res.json()) as { data?: Array<Record<string, any>> };
  return payload.data ?? [];
}

async function getRuns() {
  const res = await fetch(`${API_BASE}/api/admin/runs`, { cache: "no-store" });
  if (!res.ok) return [];
  const payload = (await res.json()) as { data: Array<Record<string, any>> };
  return payload.data;
}

type HomeProps = {
  alerts: Array<Record<string, any>>;
  runs: Array<Record<string, any>>;
  /** Computed in getServerSideProps so server and client HTML match (no timezone drift). */
  alertsToday: number;
  /** YYYY-MM-DD from query, or null if unset */
  from: string | null;
  to: string | null;
};

export const getServerSideProps: GetServerSideProps<HomeProps> = async (ctx) => {
  const from = ctx.query.from ? String(ctx.query.from).slice(0, 10) : null;
  const to = ctx.query.to ? String(ctx.query.to).slice(0, 10) : null;
  const range = { from: from ?? undefined, to: to ?? undefined };
  const [alerts, alertsForStats, runs] = await Promise.all([
    getAlerts(range),
    getAlertsForStats(),
    getRuns()
  ]);
  const alertsToday = countDetectionsOnUtcDay(
    alertsForStats as Array<{ detectedAt: string }>,
    new Date()
  );
  return { props: { alerts, runs, alertsToday, from, to } };
};

function maxNotional(alerts: Array<Record<string, any>>): string {
  if (alerts.length === 0) return "0";
  return String(
    alerts.reduce((max, a) => Math.max(max, Number(a.notional)), Number(alerts[0].notional))
  );
}

export default function HomePage({ alerts, runs, alertsToday, from, to }: HomeProps) {
  const largest = maxNotional(alerts);
  const lastRun = runs[0]?.finishedAt;
  const lastRunLabel =
    lastRun == null ? "n/a" : formatDateTimeUtc(String(lastRun));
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
    from || to ? { ...(from ? { from } : {}), ...(to ? { to } : {}) } as Record<string, string> : null;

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
        <form method="get" action="/" className="mt-4 flex max-w-3xl flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs text-slate-400">
            From
            <input
              name="from"
              type="date"
              defaultValue={from ?? ""}
              className="rounded-md border border-slate-600 bg-slate-950/80 px-2 py-2 text-sm text-slate-100"
            />
          </label>
          <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-xs text-slate-400">
            To
            <input
              name="to"
              type="date"
              defaultValue={to ?? ""}
              className="rounded-md border border-slate-600 bg-slate-950/80 px-2 py-2 text-sm text-slate-100"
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
                href="/"
                className="inline-flex items-center justify-center rounded-md border border-slate-600 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
              >
                Clear
              </Link>
            ) : null}
          </div>
        </form>
      </section>

      <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-4">
        <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">Alerts today (UTC)</div>
          <div className="mt-2 text-2xl font-semibold">{alertsToday}</div>
        </div>
        <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">
            {hasRange ? "Largest in range" : "Largest in list"}
          </div>
          <div className="mt-2 text-2xl font-semibold">${largest}</div>
        </div>
        <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">Alerts in list</div>
          <div className="mt-2 text-2xl font-semibold">{alerts.length}</div>
        </div>
        <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-4">
          <div className="text-xs uppercase tracking-wide text-slate-400">Last ingestion</div>
          <div className="mt-2 text-sm font-medium">{lastRunLabel}</div>
        </div>
      </div>

      <div className="mt-8 overflow-x-auto rounded-2xl border border-slate-800/80 bg-slate-900/70 p-4 backdrop-blur">
        {alerts.length === 0 ? (
          <p className="text-sm text-slate-400">
            No first-whale alerts in this range. Widen the dates or clear the filter to see recent activity.
          </p>
        ) : (
        <table className="w-full text-left text-sm text-slate-200">
          <thead>
            <tr className="text-xs uppercase tracking-wide text-slate-400">
              <th className="pb-3">Detected</th>
              <th className="pb-3">Wallet</th>
              <th className="pb-3">Previous Bets</th>
              <th className="pb-3">Market</th>
              <th className="pb-3">Side/Outcome</th>
              <th className="pb-3">Size</th>
              <th className="pb-3">Price</th>
              <th className="pb-3">Notional</th>
              <th className="pb-3">Tx</th>
            </tr>
          </thead>
          <tbody>
            {alerts.map((alert) => (
              <tr key={alert.id} className="border-t border-slate-800/80">
                <td className="py-3">{formatDateTimeUtc(alert.detectedAt)}</td>
                <td className="py-3">
                  <Link
                    href={
                      walletQuery
                        ? { pathname: `/wallet/${alert.walletAddress}`, query: walletQuery }
                        : `/wallet/${alert.walletAddress}`
                    }
                    className="text-cyan-300 hover:text-cyan-200"
                  >
                    {shortAddress(alert.walletAddress)}
                  </Link>
                </td>
                <td className="py-3">
                  {Math.max((alert.wallet?.totalTradesSeen ?? 1) - 1, 0)}
                </td>
                <td className="py-3">{alert.trade.marketTitle ?? alert.trade.marketSlug ?? "Unknown market"}</td>
                <td className="py-3">
                  {alert.trade.side} / {alert.trade.outcome ?? "N/A"}
                </td>
                <td className="py-3">{alert.trade.size}</td>
                <td className="py-3">{alert.trade.price}</td>
                <td className="py-3 font-semibold text-cyan-200">${alert.notional}</td>
                <td className="py-3">
                  {alert.trade.transactionHash ? (
                    <a
                      href={`https://polygonscan.com/tx/${alert.trade.transactionHash}`}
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
