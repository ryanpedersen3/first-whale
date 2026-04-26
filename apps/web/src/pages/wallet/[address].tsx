import type { GetServerSideProps } from "next";
import Link from "next/link";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";

async function getWallet(address: string) {
  const res = await fetch(`${API_BASE}/api/wallets/${address}`, { cache: "no-store" });
  if (!res.ok) return null;
  return (await res.json()) as Record<string, any>;
}

type WalletPageProps = {
  wallet: Record<string, any> | null;
  from: string | null;
  to: string | null;
  /** Trades in DB for this wallet (before date filter). */
  totalTrades: number;
};

export const getServerSideProps: GetServerSideProps<WalletPageProps> = async (ctx) => {
  const address = String(ctx.params?.address ?? "");
  const from = ctx.query.from ? String(ctx.query.from).slice(0, 10) : null;
  const to = ctx.query.to ? String(ctx.query.to).slice(0, 10) : null;

  const raw = await getWallet(address);
  if (!raw) {
    return { props: { wallet: null, from, to, totalTrades: 0 } };
  }

  const totalTrades = Array.isArray(raw.trades) ? raw.trades.length : 0;
  let trades: unknown[] = Array.isArray(raw.trades) ? [...raw.trades] : [];
  if (from || to) {
    const start = from ? new Date(`${from}T00:00:00.000Z`).getTime() : -Infinity;
    const end = to ? new Date(`${to}T23:59:59.999Z`).getTime() : Infinity;
    trades = trades.filter((t) => {
      const row = t as { timestamp: string };
      const ts = new Date(row.timestamp).getTime();
      return ts >= start && ts <= end;
    });
  }

  return { props: { wallet: { ...raw, trades }, from, to, totalTrades } };
};

export default function WalletPage({ wallet, from, to, totalTrades }: WalletPageProps) {
  if (!wallet) {
    return (
      <main className="mx-auto max-w-4xl px-6 py-10">
        <div className="rounded-xl border border-slate-800/80 bg-slate-900/70 p-6">Wallet not found.</div>
      </main>
    );
  }

  const hasRange = Boolean(from || to);
  const homeHref =
    from || to ? { pathname: "/", query: { ...(from ? { from } : {}), ...(to ? { to } : {}) } } : "/";

  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <p className="text-sm text-slate-500">
        <Link href={homeHref} className="text-cyan-300 hover:text-cyan-200">
          ← Home
        </Link>
      </p>
      <h1 className="mt-4 text-3xl font-semibold">Wallet {wallet.address}</h1>
      <p className="mt-2 text-slate-400">
        Public pseudonymous wallet-level data only. This app does not deanonymize users.
      </p>

      <section className="mt-6 rounded-2xl border border-slate-800/80 bg-slate-900/60 p-5 backdrop-blur">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-300">Trades in date range (UTC)</h2>
        <p className="mt-1 text-sm text-slate-400">Filters the trade list only. Inclusive of both day boundaries.</p>
        <form method="get" className="mt-4 flex max-w-3xl flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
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
                href={`/wallet/${encodeURIComponent(wallet.address)}`}
                className="inline-flex items-center justify-center rounded-md border border-slate-600 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
              >
                Clear
              </Link>
            ) : null}
          </div>
        </form>
        {hasRange ? (
          <p className="mt-3 text-sm text-slate-400">
            Showing {wallet.trades.length} of {totalTrades} trade{totalTrades === 1 ? "" : "s"} stored for this wallet.
          </p>
        ) : null}
      </section>

      <div className="mt-6 rounded-2xl border border-slate-800/80 bg-slate-900/70 p-5 backdrop-blur">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-300">First observed trade</h2>
        <pre className="mt-3 overflow-auto rounded-lg bg-slate-950/80 p-3 text-xs text-slate-200">
          {JSON.stringify(wallet.firstTrade, null, 2)}
        </pre>
      </div>
      <div className="mt-6 rounded-2xl border border-slate-800/80 bg-slate-900/70 p-5 backdrop-blur">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-300">
          {hasRange ? "Trades in range" : "All known trades"}
        </h2>
        {hasRange && wallet.trades.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">No trades in this range.</p>
        ) : null}
        {!(hasRange && wallet.trades.length === 0) ? (
          <pre className="mt-3 max-h-[420px] overflow-auto rounded-lg bg-slate-950/80 p-3 text-xs text-slate-200">
            {JSON.stringify(wallet.trades, null, 2)}
          </pre>
        ) : null}
      </div>
    </main>
  );
}
