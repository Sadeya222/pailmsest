import { db } from "@/db";
import { sql } from "drizzle-orm";
import { ConsentPill } from "@/components/ConsentModal";
import { CollectorConsole } from "@/components/CollectorConsole";
import { RecordLedger } from "@/components/RecordLedger";
import { ConsentControls } from "@/components/ConsentControls";

export const dynamic = "force-dynamic";

function Mark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} width="26" height="26" aria-hidden="true" focusable="false">
      <rect x="3.5" y="2.5" width="17" height="26" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7.5 8.5h9M7.5 12.5h9M7.5 16.5h6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
      <circle cx="23" cy="21.5" r="7" fill="#f6f1e7" stroke="#c8452f" strokeWidth="1.7" />
      <path d="M23 17.6v4l2.7 1.9" fill="none" stroke="#c8452f" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const STEPS: { n: string; title: string; body: string; meta: string }[] = [
  {
    n: "01",
    title: "Browser",
    body: "The consent gate decides everything. Decline writes ai_training_consent=declined and stops here — no read, no queue, no request. Accept writes localStorage plus a SameSite=Lax; Secure cookie, reads the 90-day record from this origin and hands the first batch to the queue.",
    meta: "localStorage · cookie · ≤100 events/batch",
  },
  {
    n: "02",
    title: "Fastify",
    body: "The ingest API authenticates the x-api-key header in constant time or verifies a Supabase access token, validates the body against a JSON schema, and answers 403 before any write when consent_accepted is not true. Occurred_at values outside the window are filtered, not stored.",
    meta: "helmet · cors allow-list · rate limit · 512 KiB cap",
  },
  {
    n: "03",
    title: "Supabase",
    body: "Rows are inserted with the service role. RLS is enabled on both tables with policies scoped to service_role only, anon and authenticated hold no grants, and the composite index (user_id, occurred_at DESC) serves the training query.",
    meta: "user_consents · user_activity_logs · RLS",
  },
  {
    n: "04",
    title: "Your training pipeline",
    body: "Read the window straight from Postgres with the shipped helper, or run the query your pipeline already uses. A scheduled prune deletes anything older than the retention window so the table never grows past 90 days of history.",
    meta: "select * from training_window($1, 90)",
  },
];

const CURL_EXAMPLE = `curl -X POST https://collector.example.com/api/v1/collect \\
  -H 'content-type: application/json' \\
  -H "x-api-key: $COLLECTOR_API_KEY" \\
  -d '{
    "user_id": "6f1c9e2a-...",
    "consent_accepted": true,
    "consent_timestamp": "2026-05-14T09:12:44.881Z",
    "events": [
      { "event_type": "page_view",
        "payload": { "path": "/pricing" },
        "occurred_at": "2026-05-14T09:12:44.881Z" }
    ]
  }'

# 201 Created
# { "status":"stored", "inserted_count":118, "dropped_count":2 }`;

const SQL_EXAMPLE = `-- migration: supabase/migrations/0001_init_consent_and_activity.sql
create index user_activity_logs_user_id_occurred_at_idx
  on public.user_activity_logs (user_id, occurred_at desc);

-- your pipeline
select * from training_window($1, 90);`;

export default async function HomePage() {
  let databaseOk = false;
  try {
    await db.execute(sql`select 1`);
    databaseOk = true;
  } catch {
    databaseOk = false;
  }

  const today = new Date();
  const windowStart = new Date(today.getTime() - 89 * 86_400_000);
  const days = Array.from({ length: 90 }, (_, index) => new Date(windowStart.getTime() + index * 86_400_000));
  const formatDate = (date: Date) => date.toISOString().slice(0, 10);

  return (
    <div className="relative">
      {/* ---------------------------------------------------------------- header */}
      <header className="sticky top-0 z-30 border-b border-ink/15 bg-paper/92 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3 sm:px-6">
          <a href="#top" className="flex items-center gap-2.5 text-ink">
            <Mark />
            <span className="font-display text-[20px] leading-none">Palimpsest</span>
          </a>
          <nav className="ml-auto hidden gap-6 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-soft md:flex">
            <a className="transition hover:text-stamp" href="#record">The record</a>
            <a className="transition hover:text-stamp" href="#window">The window</a>
            <a className="transition hover:text-stamp" href="#pipeline">The pipeline</a>
            <a className="transition hover:text-stamp" href="#consent">Consent</a>
          </nav>
          <ConsentPill />
        </div>
      </header>

      {/* ----------------------------------------------------------------- hero */}
      <section id="top" className="relative isolate overflow-hidden border-b border-ink/15">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="images/records-desk.jpg"
          alt=""
          aria-hidden="true"
          className="absolute inset-0 -z-20 h-full w-full object-cover object-center"
        />
        <div
          className="absolute inset-0 -z-10"
          style={{
            backgroundImage:
              "linear-gradient(100deg, #f6f1e7 0%, rgba(246,241,231,0.96) 42%, rgba(246,241,231,0.78) 68%, rgba(246,241,231,0.45) 100%)",
          }}
        />

        <div className="mx-auto grid max-w-6xl gap-10 px-4 pt-12 pb-14 sm:px-6 lg:grid-cols-[1.1fr_0.9fr] lg:pt-16 lg:pb-20">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-stamp">Form AC-90 · first-party data consent</p>
            <h1 className="mt-4 font-display text-[clamp(2.5rem,6.5vw,4.75rem)] leading-[0.96] text-ink">
              Ninety days of you,
              <br />
              kept in your own hand.
            </h1>
            <p className="mt-6 max-w-xl text-[17px] leading-[1.62] text-ink-soft">
              Palimpsest trains your personal AI agent on your own record: the last 90 days of activity on this domain — pages, clicks,
              stored preferences, session history. Nothing is read from this browser until you sign the form, and nothing older than 90
              days is ever written to the database.
            </p>

            <div className="mt-7 flex flex-wrap gap-3">
              <a
                href="#consent"
                className="border border-stamp bg-stamp px-5 py-3 font-mono text-[12px] uppercase tracking-[0.16em] text-paper transition hover:bg-[#a93724]"
              >
                Review consent
              </a>
              <a
                href="#record"
                className="border border-ink/30 px-5 py-3 font-mono text-[12px] uppercase tracking-[0.16em] text-ink transition hover:border-ink hover:bg-ink hover:text-paper"
              >
                See what leaves this page
              </a>
            </div>

            <dl className="mt-9 grid grid-cols-2 gap-px border border-ink/15 bg-ink/15 sm:grid-cols-4">
              {[
                ["90", "days retained"],
                ["0", "rows before consent"],
                ["100", "events per batch"],
                ["1", "reader: service role"],
              ].map(([value, label]) => (
                <div key={label} className="bg-paper px-4 py-3">
                  <dt className="font-display text-[26px] leading-none text-ink">{value}</dt>
                  <dd className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-taupe">{label}</dd>
                </div>
              ))}
            </dl>
          </div>

          <CollectorConsole />
        </div>
      </section>

      {/* --------------------------------------------------------------- record */}
      <section id="record" className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:py-20">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-ink pb-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-taupe">Section 01</p>
            <h2 className="mt-2 font-display text-[clamp(1.9rem,4vw,3rem)] leading-[1.02] text-ink">What leaves this page</h2>
          </div>
          <p className="max-w-md text-[15px] leading-[1.6] text-ink-soft">
            A live read of the first-party record this origin already holds. The table below is populated from your browser only after
            consent — before that it reports nothing at all.
          </p>
        </div>

        <div className="mt-8">
          <RecordLedger />
        </div>

        <div className="mt-6 grid gap-6 sm:grid-cols-3">
          {[
            {
              title: "Consent first",
              body: "The API re-checks consent_accepted on every request and answers 403 without touching a table when it is not true.",
            },
            {
              title: "Batched, then retried",
              body: "Batches of up to 100 events with exponential backoff and jitter on network errors, 408, 429 and 5xx. The queue survives a reload.",
            },
            {
              title: "Declined means inert",
              body: "A declined decision is persisted locally, the queue and history are purged, and the tracker is unbound from the document.",
            },
          ].map((item) => (
            <div key={item.title} className="border-t-2 border-ink pt-4">
              <h3 className="font-mono text-[11px] uppercase tracking-[0.16em] text-stamp">{item.title}</h3>
              <p className="mt-2 text-[14px] leading-[1.6] text-ink-soft">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ---------------------------------------------------------------- band */}
      <div className="relative isolate h-28 overflow-hidden border-y border-ink/15 sm:h-36">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="images/stamp-band.jpg"
          alt=""
          aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover opacity-80 mix-blend-multiply"
        />
        <div className="absolute inset-0 bg-paper/35" />
        <p className="relative mx-auto flex h-full max-w-6xl items-center px-4 font-mono text-[10px] uppercase tracking-[0.28em] text-ink/80 sm:px-6">
          Tear along the perforation · record retained 90 days · then destroyed
        </p>
      </div>

      {/* --------------------------------------------------------------- window */}
      <section id="window" className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:py-20">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-ink pb-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-taupe">Section 02</p>
            <h2 className="mt-2 font-display text-[clamp(1.9rem,4vw,3rem)] leading-[1.02] text-ink">The ninety-day window</h2>
          </div>
          <p className="max-w-md text-[15px] leading-[1.6] text-ink-soft">
            Every timestamp is checked on ingest: older than the window is dropped, further ahead than five minutes of clock skew is
            dropped, and a scheduled prune deletes expired rows so the table stays bounded.
          </p>
        </div>

        <div className="mt-8 border border-ink/15 bg-paper p-4 sm:p-6">
          <div className="grid grid-cols-[repeat(15,minmax(0,1fr))] gap-1.5 sm:grid-cols-[repeat(30,minmax(0,1fr))]">
            {days.map((date, index) => {
              const isToday = index === days.length - 1;
              const isRecent = index >= days.length - 15;
              return (
                <span
                  key={date.toISOString()}
                  title={`day ${index} · ${formatDate(date)}`}
                  className={`aspect-square border ${
                    isToday
                      ? "border-stamp bg-stamp"
                      : isRecent
                        ? "border-ink/40 bg-ink/20"
                        : "border-rule bg-transparent"
                  }`}
                />
              );
            })}
          </div>
          <div className="mt-4 flex flex-wrap items-baseline justify-between gap-3 font-mono text-[11px] uppercase tracking-[0.14em] text-taupe">
            <span>
              Day 0 · <span className="text-ink">{formatDate(windowStart)}</span>
            </span>
            <span className="text-taupe">15 most recent days shaded</span>
            <span>
              Day 89 · <span className="text-stamp">today {formatDate(today)}</span>
            </span>
          </div>
        </div>

        <div className="mt-8 grid gap-6 lg:grid-cols-2">
          <pre className="overflow-x-auto border border-ink/20 bg-ink px-4 py-4 font-mono text-[11.5px] leading-[1.7] text-paper/90">
            {SQL_EXAMPLE}
          </pre>
          <div className="grid gap-4">
            {[
              ["Ingest filter", "occurred_at < now() − 90d or > now() + 5min is counted as dropped and never inserted."],
              ["Retention prune", "Every 6 hours the API deletes rows older than RETENTION_DAYS and logs the count."],
              ["Composite index", "(user_id, occurred_at DESC) — the exact access path of a per-user window scan."],
              ["RLS", "Policies scoped to service_role; anon and authenticated are revoked outright."],
            ].map(([title, body]) => (
              <div key={title} className="border-l-2 border-stamp pl-4">
                <h3 className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink">{title}</h3>
                <p className="mt-1 text-[14px] leading-[1.6] text-ink-soft">{body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* -------------------------------------------------------------- pipeline */}
      <section id="pipeline" className="border-y border-ink/15 bg-paper-deep/70">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:py-20">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-ink pb-4">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-taupe">Section 03</p>
              <h2 className="mt-2 font-display text-[clamp(1.9rem,4vw,3rem)] leading-[1.02] text-ink">From your browser to your pipeline</h2>
            </div>
            <p className="max-w-md text-[15px] leading-[1.6] text-ink-soft">
              One standalone service — <span className="font-mono text-[13px] text-ink">data-collector-api</span> — sits between this page
              and Supabase, behind nginx with TLS.
            </p>
          </div>

          <ol className="mt-8 grid gap-px border border-ink/15 bg-ink/15 md:grid-cols-2 xl:grid-cols-4">
            {STEPS.map((step) => (
              <li key={step.n} className="flex flex-col bg-paper p-5">
                <span className="font-display text-[34px] leading-none text-stamp">{step.n}</span>
                <h3 className="mt-3 font-mono text-[12px] uppercase tracking-[0.16em] text-ink">{step.title}</h3>
                <p className="mt-2 flex-1 text-[14px] leading-[1.6] text-ink-soft">{step.body}</p>
                <p className="mt-4 border-t border-dashed border-rule pt-3 font-mono text-[10.5px] leading-relaxed text-taupe">{step.meta}</p>
              </li>
            ))}
          </ol>

          <div className="mt-8 grid gap-6 lg:grid-cols-2">
            <div>
              <h3 className="font-mono text-[11px] uppercase tracking-[0.16em] text-taupe">Ingest request</h3>
              <pre className="mt-2 overflow-x-auto border border-ink/20 bg-ink px-4 py-4 font-mono text-[11.5px] leading-[1.7] text-paper/90">
                {CURL_EXAMPLE}
              </pre>
            </div>
            <div className="grid content-start gap-4">
              <h3 className="font-mono text-[11px] uppercase tracking-[0.16em] text-taupe">Service surface</h3>
              <ul className="border border-ink/15 bg-paper font-mono text-[12px] text-ink-soft">
                {[
                  ["POST", "/api/v1/collect", "auth · schema · consent gate · window filter · batch insert"],
                  ["GET", "/health", "uptime + live Supabase probe, 503 when degraded"],
                  ["", "x-api-key", "constant-time compare, or Authorization: Bearer <supabase jwt>"],
                  ["", "CORS", "exact origin allow-list, no wildcard in production"],
                ].map(([verb, route, detail]) => (
                  <li key={route} className="flex flex-col gap-1 border-b border-dashed border-rule px-4 py-3 last:border-0 sm:flex-row sm:gap-4">
                    <span className="w-16 shrink-0 uppercase tracking-[0.12em] text-stamp">{verb}</span>
                    <span className="w-40 shrink-0 text-ink">{route}</span>
                    <span className="min-w-0 flex-1 break-words">{detail}</span>
                  </li>
                ))}
              </ul>
              <pre className="overflow-x-auto border border-ink/20 bg-ink px-4 py-4 font-mono text-[11.5px] leading-[1.7] text-paper/90">
{`# verify the live deployment against real Supabase
cd data-collector-api && npm run verify

11/11 live checks passed`}
              </pre>
            </div>
          </div>
        </div>
      </section>

      {/* --------------------------------------------------------------- consent */}
      <section id="consent" className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:py-20">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-ink pb-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-taupe">Section 04</p>
            <h2 className="mt-2 font-display text-[clamp(1.9rem,4vw,3rem)] leading-[1.02] text-ink">Consent, in plain words</h2>
          </div>
          <p className="max-w-md text-[15px] leading-[1.6] text-ink-soft">
            The same wording the popup shows on your first visit. Accept and decline are recorded identically — only the bytes that follow
            differ.
          </p>
        </div>

        <div className="mt-8 grid gap-8 lg:grid-cols-[1.05fr_0.95fr]">
          <ConsentControls />

          <div className="border border-ink/15 bg-paper p-5 sm:p-6">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-stamp">Notice text · form AC-90</p>
            <p className="mt-3 text-[15px] leading-[1.65] text-ink-soft">
              Accepting allows cookies and the collection of your past <strong className="text-ink">3 months (90 days)</strong> of activity
              on this site — including what is stored in your browser and the interactions you record here — so that your personal AI agent
              can be trained on your own history.
            </p>
            <ul className="mt-4 space-y-2 font-mono text-[12px] leading-relaxed text-ink-soft">
              {[
                "Accept: consent is stored in localStorage and a SameSite=Lax; Secure cookie, the 90-day record is read locally, batched and POSTed to the API, and the live tracker timestamps later interactions.",
                "Decline: the decision is stored locally only. Nothing is read, queued or transmitted, and previously queued events are purged.",
                "Either way: you can reopen this section at any time and change your mind; withdrawing purges the local queue and history.",
              ].map((line) => (
                <li key={line} className="flex gap-3">
                  <span className="mt-[7px] h-1.5 w-1.5 shrink-0 bg-stamp" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- footer */}
      <footer className="border-t border-ink/15 bg-ink text-paper/80">
        <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
          <div className="flex flex-wrap items-start justify-between gap-8">
            <div className="max-w-sm">
              <div className="flex items-center gap-2.5 text-paper">
                <Mark />
                <span className="font-display text-[20px] leading-none">Palimpsest</span>
              </div>
              <p className="mt-3 text-[14px] leading-[1.6] text-paper/70">
                A consent-gated 90-day record, a standalone Fastify ingest API and a Supabase schema ready for your training pipeline on the
                virtual server.
              </p>
              <p className="mt-4 font-mono text-[11px] uppercase tracking-[0.14em] text-paper/50">
                postgres ·{" "}
                <span className={databaseOk ? "text-[#7fd1a5]" : "text-stamp"}>{databaseOk ? "connected" : "unavailable"}</span>
              </p>
            </div>

            <div className="grid gap-8 sm:grid-cols-3">
              {[
                {
                  heading: "Endpoints",
                  items: ["GET /health", "POST /api/v1/collect", "AUTH_MODE=api_key_or_jwt", "CORS_ORIGINS=…"],
                },
                {
                  heading: "Site config",
                  items: ["NEXT_PUBLIC_COLLECTOR_ENDPOINT", "NEXT_PUBLIC_COLLECTOR_API_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"],
                },
                {
                  heading: "Repository",
                  items: ["supabase/migrations/0001_init_consent_and_activity.sql", "data-collector-api/", "data-collector-api/deploy/", "data-collector-api/scripts/verify-live.mjs"],
                },
              ].map((column) => (
                <div key={column.heading}>
                  <h3 className="font-mono text-[10px] uppercase tracking-[0.18em] text-paper/50">{column.heading}</h3>
                  <ul className="mt-3 space-y-2 font-mono text-[11.5px] leading-relaxed text-paper/75">
                    {column.items.map((item) => (
                      <li key={item} className="break-words">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>

          <p className="mt-10 border-t border-paper/15 pt-5 font-mono text-[10.5px] uppercase tracking-[0.16em] text-paper/45">
            © {today.getFullYear()} Palimpsest · first-party data only · retention 90 days · no third-party trackers
          </p>
        </div>
      </footer>
    </div>
  );
}
