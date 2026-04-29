"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type ChatRole = "user" | "assistant";

export type FilterAssistantContext = {
  tab: "resolved" | "active" | "assistant";
  firstBet: "all" | "yes" | "no" | "unset";
  category: "all" | "sports" | "politics" | "crypto" | "finance" | "world" | "pop-culture" | "science-tech" | "other";
  from: string | null;
  to: string | null;
};

type Msg = { role: ChatRole; content: string };

export function FilterAssistantChat(props: {
  apiBase: string;
  filterContext: FilterAssistantContext;
}) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || loading) return;
    const prior = messages;
    const next: Msg[] = [...prior, { role: "user", content: text }];
    setMessages(next);
    setInput("");
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${props.apiBase.replace(/\/$/, "")}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: next,
          filterContext: props.filterContext
        })
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        throw new Error(typeof data.message === "string" ? data.message : `Request failed (${res.status})`);
      }
      const reply = typeof data.message === "string" ? data.message : "";
      setMessages([...next, { role: "assistant", content: reply || "(empty reply)" }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setMessages(prior);
    } finally {
      setLoading(false);
    }
  }, [input, loading, messages, props.apiBase, props.filterContext]);

  return (
    <div className="w-full rounded-xl border border-emerald-900/60 bg-zinc-950/55">
      <div className="max-h-52 min-h-[6rem] overflow-y-auto px-3 py-2 text-sm">
        {messages.length === 0 ? (
          <p className="text-zinc-500">
            Ask how the date range, tabs, or first-whale filter work—answers use your current filter selection as
            context.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {messages.map((m, i) => (
              <li
                key={`${i}-${m.role}`}
                className={
                  m.role === "user"
                    ? "ml-6 rounded-lg border border-emerald-800/50 bg-emerald-950/35 px-3 py-2 text-zinc-100"
                    : "mr-6 rounded-lg border border-zinc-700/80 bg-zinc-900/40 px-3 py-2 text-zinc-200"
                }
              >
                <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
                  {m.role === "user" ? "You" : "Assistant"}
                </span>
                <div className="whitespace-pre-wrap break-words">{m.content}</div>
              </li>
            ))}
          </ul>
        )}
        {loading ? (
          <p className="mt-3 text-xs text-zinc-500" aria-live="polite">
            Thinking…
          </p>
        ) : null}
        <div ref={bottomRef} />
      </div>
      {error ? (
        <p className="border-t border-zinc-800 px-3 py-2 text-xs text-rose-300" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-col gap-2 border-t border-zinc-800 p-2 sm:flex-row sm:items-end">
        <label className="flex flex-1 flex-col gap-1 text-xs text-zinc-500">
          Message
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={1}
            placeholder="e.g. What does “first whale bet” mean here?"
            className="resize-y rounded-md border border-zinc-600 bg-zinc-950/80 px-2 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600"
            disabled={loading}
          />
        </label>
        <button
          type="button"
          onClick={() => void send()}
          disabled={loading || !input.trim()}
          className="shrink-0 rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Send
        </button>
      </div>
    </div>
  );
}
