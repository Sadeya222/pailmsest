"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

type Dataset = "consents" | "activity";
type AdminRow = Record<string, unknown>;
interface RecordsResponse {
  dataset: Dataset;
  page: number;
  pageSize: number;
  totalRows: number;
  rows: AdminRow[];
}

const DATASETS: { id: Dataset; title: string; table: string; description: string }[] = [
  { id: "activity", title: "Activity logs", table: "user_activity_logs", description: "Consent-approved events captured in the 90-day window." },
  { id: "consents", title: "Consent receipts", table: "user_consents", description: "The audit trail for each consent decision." },
];

const ACTIVITY_COLUMNS = ["user_id", "event_type", "occurred_at", "payload", "ingested_at"];
const CONSENT_COLUMNS = ["user_id", "consent_accepted", "consent_timestamp", "ip_hash", "user_agent", "created_at"];

function display(value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}

function timestamp(value: unknown) {
  if (typeof value !== "string") return display(value);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function AdminConsole() {
  const [configured, setConfigured] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [dataset, setDataset] = useState<Dataset>("activity");
  const [page, setPage] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [result, setResult] = useState<RecordsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [recordsError, setRecordsError] = useState("");

  const loadSession = useCallback(async () => {
    setCheckingSession(true);
    try {
      const response = await fetch("/api/admin/session", { cache: "no-store" });
      const data = await response.json();
      setConfigured(Boolean(data.configured));
      setAuthenticated(Boolean(data.authenticated));
    } catch {
      setLoginError("Unable to reach the admin service. Please try again.");
    } finally {
      setCheckingSession(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadSession(), 0);
    return () => window.clearTimeout(timer);
  }, [loadSession]);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setRecordsError("");
    try {
      const query = new URLSearchParams({ dataset, page: String(page) });
      if (search) query.set("user", search);
      const response = await fetch(`/api/admin/records?${query.toString()}`, { cache: "no-store" });
      const data = await response.json();
      if (response.status === 401) {
        setAuthenticated(false);
        setResult(null);
        return;
      }
      if (!response.ok) throw new Error(data.error ?? "Could not load records.");
      setResult(data as RecordsResponse);
    } catch (error) {
      setRecordsError(error instanceof Error ? error.message : "Could not load records.");
    } finally {
      setLoading(false);
    }
  }, [dataset, page, search]);

  useEffect(() => {
    if (!authenticated) return;
    const timer = window.setTimeout(() => void loadRecords(), 0);
    return () => window.clearTimeout(timer);
  }, [authenticated, loadRecords]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginError("");
    try {
      const response = await fetch("/api/admin/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Sign in failed.");
      setPassword("");
      setAuthenticated(true);
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "Sign in failed.");
    }
  }

  async function signOut() {
    await fetch("/api/admin/session", { method: "DELETE" });
    setAuthenticated(false);
    setResult(null);
  }

  function applySearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(0);
    setSearch(searchInput.trim());
  }

  const columns = dataset === "activity" ? ACTIVITY_COLUMNS : CONSENT_COLUMNS;
  const pageCount = result ? Math.max(1, Math.ceil(result.totalRows / result.pageSize)) : 1;
  const activeDataset = DATASETS.find((item) => item.id === dataset)!;

  return (
    <main className="relative z-10 min-h-screen px-4 py-8 sm:px-6 lg:px-10">
      <div className="mx-auto max-w-7xl">
        <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-ink/20 pb-5">
          <div>
            <Link href="/" className="font-mono text-[10px] uppercase tracking-[0.2em] text-stamp">← Palimpsest</Link>
            <h1 className="mt-2 font-display text-4xl leading-none sm:text-5xl">Records room</h1>
            <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.16em] text-taupe">Private administrator view · audit carefully</p>
          </div>
          {authenticated && (
            <button
              type="button"
              onClick={() => void signOut()}
              className="border border-ink/25 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.15em] transition hover:border-stamp hover:text-stamp"
            >
              Sign out
            </button>
          )}
        </header>

        {checkingSession ? (
          <p className="py-16 text-center font-mono text-xs uppercase tracking-widest text-taupe">Checking access…</p>
        ) : !configured ? (
          <section className="mx-auto max-w-xl border border-stamp/40 bg-white/50 p-6 sm:p-8">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-stamp">Setup required</p>
            <h2 className="mt-3 font-display text-3xl">Admin access is not configured</h2>
            <p className="mt-3 text-sm leading-6 text-ink-soft">
              Add <code>ADMIN_PASSWORD</code> (at least 16 characters) and <code>ADMIN_SESSION_SECRET</code> (at least 32 characters) to the Vercel project’s Production environment, then redeploy. Keep both values private.
            </p>
          </section>
        ) : !authenticated ? (
          <section className="mx-auto max-w-md border border-ink/15 bg-white/55 p-6 sm:p-8">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-taupe">Restricted area</p>
            <h2 className="mt-3 font-display text-3xl">Administrator sign in</h2>
            <p className="mt-2 text-sm leading-6 text-ink-soft">Activity and consent records contain private data. Sign in to continue.</p>
            <form onSubmit={signIn} className="mt-6 space-y-4">
              <label className="block">
                <span className="mb-2 block font-mono text-[10px] uppercase tracking-[0.14em] text-ink-soft">Admin password</span>
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                  required
                  className="w-full border border-ink/25 bg-paper px-3 py-3 text-sm outline-none focus:border-stamp"
                />
              </label>
              {loginError && <p role="alert" className="text-sm text-stamp">{loginError}</p>}
              <button className="w-full border border-stamp bg-stamp px-4 py-3 font-mono text-[11px] uppercase tracking-[0.16em] text-paper transition hover:bg-[#a93724]">
                Unlock records
              </button>
            </form>
          </section>
        ) : (
          <>
            <section className="mb-6 grid gap-4 sm:grid-cols-3">
              <div className="border border-ink/15 bg-white/45 p-5 sm:col-span-2">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-taupe">Current dataset</p>
                <h2 className="mt-2 font-display text-3xl">{activeDataset.title}</h2>
                <p className="mt-1 text-sm text-ink-soft">{activeDataset.description}</p>
              </div>
              <div className="border border-ink/15 bg-white/45 p-5">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-taupe">Matching records</p>
                <p className="mt-2 font-display text-4xl">{result?.totalRows ?? "—"}</p>
              </div>
            </section>

            <section className="border border-ink/15 bg-white/45">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/15 p-4 sm:p-5">
                <div className="flex flex-wrap gap-2">
                  {DATASETS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => { setDataset(item.id); setPage(0); }}
                      aria-pressed={dataset === item.id}
                      className={`border px-3 py-2 font-mono text-[10px] uppercase tracking-[0.12em] transition ${dataset === item.id ? "border-ink bg-ink text-paper" : "border-ink/20 hover:border-ink"}`}
                    >
                      {item.title}
                    </button>
                  ))}
                </div>
                <form onSubmit={applySearch} className="flex w-full max-w-md gap-2 sm:w-auto">
                  <input
                    type="search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    placeholder="Filter by user ID"
                    aria-label="Filter by user ID"
                    className="min-w-0 flex-1 border border-ink/20 bg-paper px-3 py-2 text-sm outline-none focus:border-stamp sm:w-52"
                  />
                  <button className="border border-ink/25 px-3 py-2 font-mono text-[10px] uppercase tracking-wider hover:border-ink">Filter</button>
                </form>
              </div>

              {recordsError && <p role="alert" className="m-4 border border-stamp/30 bg-stamp/5 p-3 text-sm text-stamp">{recordsError}</p>}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] border-collapse text-left">
                  <thead className="bg-paper-deep/60">
                    <tr>{columns.map((column) => <th key={column} className="border-b border-ink/15 px-4 py-3 font-mono text-[9px] uppercase tracking-[0.13em] text-ink-soft">{column.replaceAll("_", " ")}</th>)}</tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr><td colSpan={columns.length} className="px-4 py-12 text-center font-mono text-xs uppercase tracking-widest text-taupe">Loading records…</td></tr>
                    ) : result?.rows.length ? result.rows.map((row, index) => (
                      <tr key={String(row.id ?? `${row.user_id}-${row.occurred_at ?? row.created_at}-${index}`)} className="align-top odd:bg-white/35">
                        {columns.map((column) => {
                          const value = row[column];
                          const isPayload = column === "payload";
                          const isTime = ["occurred_at", "consent_timestamp", "ingested_at", "created_at"].includes(column);
                          return (
                            <td key={column} className="max-w-[360px] border-b border-ink/10 px-4 py-3 text-xs leading-5 text-ink-soft">
                              {isPayload ? (
                                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px]">{display(value)}</pre>
                              ) : (
                                <span className="break-words">{isTime ? timestamp(value) : display(value)}</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    )) : (
                      <tr><td colSpan={columns.length} className="px-4 py-12 text-center text-sm text-taupe">{loading ? "Loading…" : "No records found."}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-ink/15 px-4 py-4 sm:px-5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-taupe">
                  {result && result.totalRows > 0 ? `${page * (result?.pageSize ?? 25) + 1}–${Math.min((page + 1) * (result?.pageSize ?? 25), result.totalRows)} of ${result.totalRows}` : "0 records"}
                  {search ? ` · user ${search}` : ""}
                </p>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setPage((value) => Math.max(0, value - 1))} disabled={page === 0 || loading} className="border border-ink/20 px-3 py-2 font-mono text-[10px] uppercase disabled:opacity-35">Previous</button>
                  <span className="px-2 py-2 font-mono text-[10px] text-taupe">Page {page + 1} / {pageCount}</span>
                  <button type="button" onClick={() => setPage((value) => value + 1)} disabled={loading || page + 1 >= pageCount} className="border border-ink/20 px-3 py-2 font-mono text-[10px] uppercase disabled:opacity-35">Next</button>
                </div>
              </footer>
            </section>
            <p className="mt-4 font-mono text-[9px] uppercase tracking-wider text-taupe">Records are shown newest first. Access expires after eight hours; sign out on shared devices.</p>
          </>
        )}
      </div>
    </main>
  );
}
