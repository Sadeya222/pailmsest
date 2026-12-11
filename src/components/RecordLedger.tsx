"use client";

import { useCallback, useEffect, useState } from "react";
import { gatherSnapshot, type Snapshot } from "@/lib/collector/gather";
import { useCollector } from "@/lib/collector/use-collector";

interface SourceRow {
  id: string;
  label: string;
  detail: string;
  count: (snapshot: Snapshot) => number;
  sample: (snapshot: Snapshot) => string;
}

const SOURCES: SourceRow[] = [
  {
    id: "ls",
    label: "localStorage",
    detail: "preferences, feature flags, onboarding state",
    count: (s) => s.counts.local_storage,
    sample: (s) => s.local_storage.slice(0, 3).map((item) => `${item.key} (${item.size}B)`).join(", ") || "empty",
  },
  {
    id: "ss",
    label: "sessionStorage",
    detail: "per-tab state, wizard position, draft values",
    count: (s) => s.counts.session_storage,
    sample: (s) => s.session_storage.slice(0, 3).map((item) => `${item.key} (${item.size}B)`).join(", ") || "empty",
  },
  {
    id: "ck",
    label: "Cookies (non-HttpOnly)",
    detail: "first-party identifiers, A/B bucket, locale",
    count: (s) => s.counts.cookies,
    sample: (s) => s.cookies.slice(0, 3).map((item) => `${item.name} (${item.size}B)`).join(", ") || "empty",
  },
  {
    id: "idb",
    label: "IndexedDB",
    detail: "offline caches, drafts, media blobs",
    count: (s) => s.counts.indexeddb_databases,
    sample: (s) =>
      s.indexeddb
        .slice(0, 2)
        .map((db) => `${db.name} [${db.stores.map((store) => `${store.name}:${store.count ?? "?"}`).join(" ")}]`)
        .join(", ") || "empty",
  },
  {
    id: "hs",
    label: "Recorded history",
    detail: "timestamped pages, clicks, forms, scroll depth",
    count: (s) => s.counts.history,
    sample: (s) =>
      s.history
        .slice(-3)
        .map((item) => `${item.type}@${item.at.slice(11, 19)}`)
        .join(", ") || "no events yet",
  },
];

/** Reads the real first-party record from this origin and displays it. */
export function RecordLedger() {
  const { consent } = useCollector();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    setReading(true);
    setError(null);
    try {
      const result = await gatherSnapshot();
      setSnapshot(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReading(false);
    }
  }, []);

  // React to consent changes without cascading renders: the read itself is
  // deferred to a macrotask so state only updates from the async path.
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (consent !== "accepted") {
        setSnapshot(null);
        setError(null);
        return;
      }
      setReading(true);
      setError(null);
      gatherSnapshot()
        .then((result) => {
          if (!cancelled) setSnapshot(result);
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setReading(false);
        });
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [consent]);

  return (
    <div className="border border-ink/15 bg-paper">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/15 px-4 py-3 sm:px-6">
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-taupe">
          Live read · {consent === "accepted" ? "this origin" : "locked until consent"}
        </span>
        <button
          type="button"
          onClick={() => void read()}
          disabled={consent !== "accepted" || reading}
          className="border border-ink/30 px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-ink transition hover:border-ink hover:bg-ink hover:text-paper disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          {reading ? "reading…" : "Re-read origin"}
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-left">
          <thead>
            <tr className="border-b border-ink/15 font-mono text-[10px] uppercase tracking-[0.16em] text-taupe">
              <th className="px-4 py-2.5 font-normal sm:px-6">Source</th>
              <th className="px-3 py-2.5 font-normal">Found</th>
              <th className="px-3 py-2.5 font-normal">Sample keys</th>
              <th className="px-4 py-2.5 font-normal sm:px-6">Window</th>
            </tr>
          </thead>
          <tbody className="font-mono text-[12px] text-ink-soft">
            {SOURCES.map((source) => (
              <tr key={source.id} className="border-b border-dashed border-rule last:border-0">
                <td className="px-4 py-3 sm:px-6">
                  <span className="block text-ink">{source.label}</span>
                  <span className="block text-[11px] text-taupe">{source.detail}</span>
                </td>
                <td className="px-3 py-3 text-ink">
                  {snapshot ? source.count(snapshot) : <span className="text-taupe">—</span>}
                </td>
                <td className="max-w-[260px] truncate px-3 py-3" title={snapshot ? source.sample(snapshot) : ""}>
                  {snapshot ? source.sample(snapshot) : <span className="text-taupe">not read</span>}
                </td>
                <td className="px-4 py-3 text-taupe sm:px-6">90 days</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="border-t border-ink/15 px-4 py-3 font-mono text-[11px] leading-relaxed text-taupe sm:px-6">
        {consent !== "accepted" ? (
          <>
            Nothing has been read from this origin. The collector stays inert until consent is granted, and a declined decision means no
            read, no queue and no request.
          </>
        ) : error ? (
          <span className="text-stamp">read failed: {error}</span>
        ) : snapshot ? (
          <>
            Read locally at {new Date(snapshot.collected_at).toLocaleTimeString()} · {snapshot.origin} ·{" "}
            {snapshot.counts.local_storage + snapshot.counts.session_storage + snapshot.counts.cookies} storage items,{" "}
            {snapshot.counts.indexeddb_databases} IndexedDB databases, {snapshot.counts.history} recorded events
            {snapshot.notes.length > 0 ? ` · ${snapshot.notes.join("; ")}` : ""}
          </>
        ) : (
          "reading this origin…"
        )}
      </div>
    </div>
  );
}
