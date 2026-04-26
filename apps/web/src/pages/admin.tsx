"use client";

import { useEffect, useState } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";

export default function AdminPage() {
  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(false);

  const loadRuns = async () => {
    const [runsRes, statusRes] = await Promise.all([
      fetch(`${API_BASE}/api/admin/runs`),
      fetch(`${API_BASE}/api/admin/status`)
    ]);
    const runsPayload = (await runsRes.json()) as { data: Array<Record<string, unknown>> };
    const statusPayload = (await statusRes.json()) as Record<string, unknown>;
    setRuns(runsPayload.data);
    setStatus(statusPayload);
  };

  const trigger = async () => {
    setLoading(true);
    await fetch(`${API_BASE}/api/admin/ingest`, { method: "POST" });
    await loadRuns();
    setLoading(false);
  };

  const triggerBackfill = async () => {
    setLoading(true);
    await fetch(`${API_BASE}/api/admin/backfill`, { method: "POST" });
    await loadRuns();
    setLoading(false);
  };

  useEffect(() => {
    void loadRuns();
  }, []);

  return (
    <main className="mx-auto max-w-5xl px-6 py-10">
      <h1 className="text-3xl font-semibold">Admin / Dev</h1>
      <p className="mt-2 text-slate-300">Manual controls for ingestion, backfills, and worker observability.</p>
      <div className="mt-4 flex gap-3">
        <button
          className="rounded-md bg-cyan-600 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
          onClick={trigger}
          disabled={loading}
        >
          {loading ? "Triggering..." : "Trigger ingestion manually"}
        </button>
        <button
          className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
          onClick={triggerBackfill}
          disabled={loading}
        >
          {loading ? "Triggering..." : "Run backfill"}
        </button>
      </div>
      <div className="mt-6 rounded-2xl border border-slate-800/80 bg-slate-900/70 p-5 backdrop-blur">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-300">Worker status</h2>
        <pre className="mt-3 overflow-auto rounded-lg bg-slate-950/80 p-3 text-xs text-slate-200">
          {JSON.stringify(status, null, 2)}
        </pre>
      </div>
      <div className="mt-6 rounded-2xl border border-slate-800/80 bg-slate-900/70 p-5 backdrop-blur">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-300">Ingestion runs</h2>
        <pre className="mt-3 overflow-auto rounded-lg bg-slate-950/80 p-3 text-xs text-slate-200">
          {JSON.stringify(runs, null, 2)}
        </pre>
      </div>
    </main>
  );
}
