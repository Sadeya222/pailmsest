"use client";

import { usePathname } from "next/navigation";
import { useCollector } from "@/lib/collector/use-collector";
import { retryNow, resetConsent, selectStatus, type CollectorStatus } from "@/lib/collector/tracker";
import { requestConsentForm } from "./ConsentModal";

const STATUS_LABEL: Record<CollectorStatus, string> = {
  disabled: "endpoint not configured",
  pending: "awaiting consent",
  queued: "queued for sync",
  syncing: "syncing",
  synced: "synced",
  error: "retrying after error",
};

const STATUS_TONE: Record<CollectorStatus, string> = {
  disabled: "bg-taupe",
  pending: "bg-ink/30",
  queued: "bg-[#c98a2b]",
  syncing: "bg-[#2f6f4f]",
  synced: "bg-stamp",
  error: "bg-stamp",
};

function windowRange(): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end.getTime() - 89 * 86_400_000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { start: fmt(start), end: fmt(end) };
}

function Row({ label, value, tone = "" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-dashed border-rule py-2 last:border-0">
      <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.16em] text-taupe">{label}</span>
      <span className={`min-w-0 break-words text-right font-mono text-[12px] text-ink ${tone}`}>{value}</span>
    </div>
  );
}

/** Live console: what the collector is doing right now, with real values. */
export function CollectorConsole() {
  const state = useCollector();
  const status = selectStatus(state);
  const { start, end } = windowRange();

  return (
    <section
      aria-label="Collector console"
      className="border border-ink/15 bg-paper/95 shadow-[0_24px_60px_rgba(16,24,40,0.14)] backdrop-blur-sm"
    >
      <header className="flex items-center justify-between border-b border-ink/15 bg-ink px-4 py-2.5">
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-paper/80">Collector console</span>
        <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-paper/70">
          <span className={`h-2 w-2 rounded-full ${STATUS_TONE[status]}`} />
          {STATUS_LABEL[status]}
        </span>
      </header>

      <div className="px-4 py-3">
        <Row label="Consent" value={state.consent} tone={state.consent === "accepted" ? "text-stamp" : ""} />
        <Row label="Recorded" value={state.consentAt ? new Date(state.consentAt).toLocaleString() : "—"} />
        <Row label="Window" value={`${start} → ${end}`} />
        <Row label="Queued" value={`${state.queueSize} event${state.queueSize === 1 ? "" : "s"}`} />
        <Row label="Tracked this session" value={String(state.eventsTracked)} />
        <Row label="Last sync" value={state.lastSync ? `${new Date(state.lastSync.at).toLocaleTimeString()} · ${state.lastSync.inserted} stored` : "never"} />
        <Row
          label="API"
          value={
            state.apiStatus === "checking"
              ? "checking…"
              : state.apiStatus === "ok"
                ? `ok · ${state.apiLatencyMs ?? "—"} ms`
                : state.configured
                  ? "unreachable"
                  : "not configured"
          }
          tone={state.apiStatus === "ok" ? "text-[#2f6f4f]" : state.apiStatus === "unreachable" ? "text-stamp" : ""}
        />
        <Row
          label="Retry"
          value={
            state.nextRetryAt
              ? `attempt ${state.attempts} · next ${new Date(state.nextRetryAt).toLocaleTimeString()}`
              : state.attempts > 0
                ? `attempt ${state.attempts} · parked (60s cadence)`
                : "idle"
          }
        />
        <Row label="User id" value={state.userId ?? "—"} />
        {state.lastError && <Row label="Last error" value={state.lastError} tone="text-stamp" />}
      </div>

      <div className="flex flex-wrap gap-2 border-t border-ink/15 px-4 py-3">
        <button
          type="button"
          onClick={() => void retryNow()}
          disabled={!state.configured || state.queueSize === 0}
          className="border border-ink/30 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-ink transition hover:border-ink hover:bg-ink hover:text-paper disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          Flush queue
        </button>
        <button
          type="button"
          onClick={requestConsentForm}
          className="border border-ink/30 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-ink transition hover:border-ink hover:bg-ink hover:text-paper focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          {state.consent === "pending" ? "Open consent form" : "Review consent"}
        </button>
        <button
          type="button"
          onClick={() => resetConsent()}
          className="border border-transparent px-3 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-taupe transition hover:text-stamp focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stamp"
        >
          Forget locally
        </button>
      </div>
    </section>
  );
}

/** Persistent bottom strip: proof the tracker stays in sync across the page. */
export function CollectorStrip() {
  const pathname = usePathname();
  const state = useCollector();
  const status = selectStatus(state);

  if (pathname.startsWith("/admin")) return null;

  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-ink/20 bg-paper/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-6xl items-center gap-3 overflow-x-auto px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-soft sm:gap-5 sm:px-6">
        <span className="flex shrink-0 items-center gap-2 text-ink">
          <span className={`h-2 w-2 rounded-full ${STATUS_TONE[status]}`} />
          {STATUS_LABEL[status]}
        </span>
        <span className="shrink-0">consent · {state.consent}</span>
        <span className="shrink-0">queue · {state.queueSize}</span>
        <span className="shrink-0">tracked · {state.eventsTracked}</span>
        <span className="shrink-0">
          api · {state.apiStatus === "ok" ? `ok ${state.apiLatencyMs ?? ""}ms` : state.apiStatus}
        </span>
        {state.lastSync && <span className="shrink-0">last · {new Date(state.lastSync.at).toLocaleTimeString()} (+{state.lastSync.inserted})</span>}
        <span className="ml-auto hidden shrink-0 text-taupe md:inline">
          {state.configured ? state.endpoint : "NEXT_PUBLIC_COLLECTOR_ENDPOINT unset"}
        </span>
      </div>
    </div>
  );
}
