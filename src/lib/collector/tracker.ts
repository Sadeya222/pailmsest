/**
 * The 90-day collector client: consent gate, queueing, batching, retry with
 * exponential backoff, the live event tracker and the observable state used by
 * the UI. SSR-safe: no window access happens at module scope.
 */
import { collectorConfig, HISTORY_STORAGE_KEY, QUEUE_STORAGE_KEY, USER_ID_STORAGE_KEY, WINDOW_DAYS } from "./config";
import { clearConsent, persistConsent, readConsent, type ConsentRecord, type ConsentState } from "./consent";
import { gatherSnapshot, readHistory, type HistoryItem } from "./gather";

const QUEUE_LIMIT = 500;
const QUEUE_BYTE_LIMIT = 380_000;
const BATCH_SIZE = 100;
const MAX_BACKOFF_MS = 60_000;
const MAX_ATTEMPTS_BEFORE_PARKING = 5;
const HISTORY_LIMIT = 400;
const HEALTH_TIMEOUT_MS = 6_000;
const REQUEST_TIMEOUT_MS = 20_000;

export interface QueuedEvent {
  event_type: string;
  payload: Record<string, unknown>;
  occurred_at: string;
}

export interface SyncRecord {
  at: string;
  status: number | null;
  inserted: number;
}

export interface CollectorState {
  ready: boolean;
  consent: ConsentState;
  consentAt: string | null;
  userId: string | null;
  configured: boolean;
  endpoint: string;
  queueSize: number;
  historySize: number;
  eventsTracked: number;
  batchesDropped: number;
  syncing: boolean;
  attempts: number;
  nextRetryAt: string | null;
  lastSync: SyncRecord | null;
  lastError: string | null;
  apiStatus: "unknown" | "checking" | "ok" | "unreachable";
  apiLatencyMs: number | null;
}

const INITIAL_STATE: CollectorState = {
  ready: false,
  consent: "pending",
  consentAt: null,
  userId: null,
  configured: collectorConfig.enabled,
  endpoint: collectorConfig.endpoint,
  queueSize: 0,
  historySize: 0,
  eventsTracked: 0,
  batchesDropped: 0,
  syncing: false,
  attempts: 0,
  nextRetryAt: null,
  lastSync: null,
  lastError: null,
  apiStatus: "unknown",
  apiLatencyMs: null,
};

let state: CollectorState = INITIAL_STATE;
const listeners = new Set<() => void>();

function emit(patch: Partial<CollectorState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSnapshot(): CollectorState {
  return state;
}

export function getServerSnapshot(): CollectorState {
  return INITIAL_STATE;
}

export type CollectorStatus = "disabled" | "pending" | "queued" | "syncing" | "synced" | "error";

/** Derived UI status -- pure so the console can render it consistently. */
export function selectStatus(s: CollectorState): CollectorStatus {
  if (!s.configured) return "disabled";
  if (s.consent === "pending") return "pending";
  if (s.lastError && s.queueSize > 0) return "error";
  if (s.syncing) return "syncing";
  if (s.queueSize > 0) return "queued";
  if (s.lastSync) return "synced";
  return s.consent === "declined" ? "pending" : "queued";
}

// ---------------------------------------------------------------------------
// Local queue + history persistence
// ---------------------------------------------------------------------------

let queue: QueuedEvent[] = [];
let queueLoaded = false;

function loadQueue(): void {
  if (queueLoaded || typeof window === "undefined") return;
  queueLoaded = true;
  try {
    const raw = window.localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as QueuedEvent[];
    if (Array.isArray(parsed)) queue = parsed.filter(isValidEvent);
  } catch (err) {
    console.warn("[collector] queue could not be read", err);
    queue = [];
  }
}

function isValidEvent(event: unknown): event is QueuedEvent {
  if (!event || typeof event !== "object") return false;
  const candidate = event as Partial<QueuedEvent>;
  return (
    typeof candidate.event_type === "string" &&
    typeof candidate.occurred_at === "string" &&
    Number.isFinite(Date.parse(candidate.occurred_at)) &&
    (candidate.payload === undefined || typeof candidate.payload === "object")
  );
}

function writeQueue(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
  } catch (err) {
    // Quota exceeded: shed the oldest half and try once more.
    console.warn("[collector] queue write failed, shedding oldest events", err);
    queue = queue.slice(Math.ceil(queue.length / 2));
    try {
      window.localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
    } catch {
      /* give up; the in-memory queue still flushes */
    }
  }
}

function writeHistory(items: HistoryItem[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items.slice(-HISTORY_LIMIT)));
  } catch {
    /* history is best-effort */
  }
}

function pruneHistory(): HistoryItem[] {
  const cutoff = Date.now() - WINDOW_DAYS * 86_400_000;
  return readHistory().filter((item) => Date.parse(item.at) >= cutoff);
}

function recordHistory(type: string, detail: string): void {
  if (typeof window === "undefined") return;
  const items = pruneHistory();
  items.push({ at: new Date().toISOString(), type, detail: detail.slice(0, 160) });
  writeHistory(items);
  emit({ historySize: Math.min(items.length, HISTORY_LIMIT) });
}

function ensureUserId(): string | null {
  if (typeof window === "undefined") return null;
  let id: string | null = null;
  try {
    id = window.localStorage.getItem(USER_ID_STORAGE_KEY);
  } catch {
    id = null;
  }
  if (!id) {
    id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `anon-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    try {
      window.localStorage.setItem(USER_ID_STORAGE_KEY, id);
    } catch {
      return null;
    }
  }
  return id;
}

function enqueue(events: QueuedEvent[]): void {
  if (events.length === 0) return;
  loadQueue();
  const now = Date.now();
  const cutoff = now - WINDOW_DAYS * 86_400_000;

  for (const event of events) {
    const ms = Date.parse(event.occurred_at);
    if (!Number.isFinite(ms) || ms < cutoff || ms > now + 300_000) continue; // outside the 90-day window
    queue.push({
      event_type: event.event_type.slice(0, 64),
      payload: event.payload ?? {},
      occurred_at: new Date(ms).toISOString(),
    });
  }

  while (queue.length > QUEUE_LIMIT) queue.shift();
  let bytes = 0;
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    bytes += JSON.stringify(queue[i]).length;
    if (bytes > QUEUE_BYTE_LIMIT) {
      queue = queue.slice(i + 1);
      break;
    }
  }

  writeQueue();
  emit({ queueSize: queue.length });
}

// ---------------------------------------------------------------------------
// HTTP sync
// ---------------------------------------------------------------------------

let inFlight = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let trackerBound = false;

function consentPayload(): { accepted: boolean; at: string } {
  const record = readConsent();
  return { accepted: record.state === "accepted", at: record.decidedAt ?? new Date().toISOString() };
}

function scheduleFlush(delayMs: number): void {
  // Never postpone a batch that is already scheduled: a steady stream of
  // interactions must not starve the sync loop.
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flush();
  }, delayMs);
}

function scheduleRetry(delayMs: number): void {
  if (retryTimer) clearTimeout(retryTimer);
  emit({ nextRetryAt: new Date(Date.now() + delayMs).toISOString() });
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flush();
  }, delayMs);
}

function backoffDelay(attempt: number): number {
  const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(attempt, 6));
  return base + Math.floor(Math.random() * 400);
}

function isTransient(status: number | null): boolean {
  if (status === null) return true; // network / timeout
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function isConfigured(): boolean {
  return collectorConfig.enabled;
}

/** Send one batch. Safe to call concurrently -- extra calls are no-ops. */
export async function flush(options: { keepalive?: boolean } = {}): Promise<void> {
  if (typeof window === "undefined" || !isConfigured()) return;
  if (inFlight) return;
  loadQueue();
  if (queue.length === 0) return;

  const consent = consentPayload();
  if (!consent.accepted) return;

  const userId = ensureUserId();
  if (!userId) {
    emit({ lastError: "user id unavailable (storage blocked)" });
    return;
  }

  const batch = queue.slice(0, BATCH_SIZE);
  const attempt = state.attempts + 1;
  inFlight = true;
  emit({ syncing: true, lastError: null });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${collectorConfig.endpoint}/api/v1/collect`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(collectorConfig.apiKey ? { "x-api-key": collectorConfig.apiKey } : {}),
      },
      body: JSON.stringify({
        user_id: userId,
        consent_accepted: true,
        consent_timestamp: consent.at,
        events: batch,
      }),
      keepalive: options.keepalive ?? false,
      signal: controller.signal,
      credentials: "omit",
      mode: "cors",
    });

    clearTimeout(timeout);

    if (response.ok) {
      const body = (await response.json().catch(() => null)) as { inserted_count?: number } | null;
      queue = queue.slice(batch.length);
      writeQueue();
      emit({
        syncing: false,
        queueSize: queue.length,
        attempts: 0,
        nextRetryAt: null,
        lastError: null,
        lastSync: {
          at: new Date().toISOString(),
          status: response.status,
          inserted: typeof body?.inserted_count === "number" ? body.inserted_count : batch.length,
        },
      });
      if (queue.length > 0) scheduleFlush(250);
      return;
    }

    const message = await response.text().catch(() => "");
    if (isTransient(response.status)) {
      handleTransientFailure(attempt, `HTTP ${response.status}${message ? `: ${message.slice(0, 160)}` : ""}`);
      return;
    }

    // Permanent rejection (4xx): drop the batch so it cannot poison the queue,
    // and surface the reason to the operator.
    queue = queue.slice(batch.length);
    writeQueue();
    emit({
      syncing: false,
      queueSize: queue.length,
      attempts: 0,
      nextRetryAt: null,
      batchesDropped: state.batchesDropped + 1,
      lastError: `batch rejected: HTTP ${response.status}${message ? ` ${message.slice(0, 160)}` : ""}`,
    });
  } catch (err) {
    clearTimeout(timeout);
    const aborted = err instanceof DOMException && err.name === "AbortError";
    handleTransientFailure(attempt, aborted ? "request timed out" : err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timeout);
    inFlight = false;
    if (!state.syncing) emit({ syncing: false });
  }
}

function handleTransientFailure(attempt: number, reason: string): void {
  const delay = backoffDelay(attempt);
  emit({
    syncing: false,
    attempts: attempt,
    lastError: reason,
    nextRetryAt: attempt >= MAX_ATTEMPTS_BEFORE_PARKING ? null : new Date(Date.now() + delay).toISOString(),
  });
  // Keep retrying forever on transient errors, but park after 5 rapid attempts
  // and fall back to a slow 60s cadence so the queue is never lost.
  const wait = attempt >= MAX_ATTEMPTS_BEFORE_PARKING ? MAX_BACKOFF_MS : delay;
  scheduleRetry(wait);
}

/** Probe the API health endpoint from the browser (CORS-enabled). */
export async function probeHealth(): Promise<void> {
  if (typeof window === "undefined" || !isConfigured()) return;
  emit({ apiStatus: "checking" });
  const started = performance.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const response = await fetch(`${collectorConfig.endpoint}/health`, {
      headers: { accept: "application/json" },
      signal: controller.signal,
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
    });
    const body = (await response.json().catch(() => null)) as { supabase?: { ok?: boolean } } | null;
    const latency = Math.round(performance.now() - started);
    if (response.ok && body?.supabase?.ok) {
      emit({ apiStatus: "ok", apiLatencyMs: latency, lastError: null });
    } else {
      emit({
        apiStatus: "unreachable",
        apiLatencyMs: latency,
        lastError: response.ok ? "API reachable but Supabase is not" : `health returned HTTP ${response.status}`,
      });
    }
  } catch (err) {
    emit({
      apiStatus: "unreachable",
      apiLatencyMs: null,
      lastError: err instanceof Error ? err.message : String(err),
    });
  } finally {
    clearTimeout(timeout);
  }
}

// ---------------------------------------------------------------------------
// Live event tracker
// ---------------------------------------------------------------------------

const SCROLL_STEPS = [25, 50, 75, 100];
let scrolledSteps = new Set<number>();

function onClick(event: MouseEvent): void {
  if (state.consent !== "accepted") return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const interactive = target.closest("a,button,[role='button'],input[type='submit'],summary");
  if (!interactive) return;
  const element = interactive as HTMLElement;
  const label = (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60) || element.id || element.tagName.toLowerCase();
  track("click", {
    tag: element.tagName.toLowerCase(),
    id: element.id || null,
    label,
    href: element instanceof HTMLAnchorElement ? element.getAttribute("href") : null,
    x: Math.round(event.clientX),
    y: Math.round(event.clientY),
  });
}

function onSubmit(event: Event): void {
  if (state.consent !== "accepted") return;
  const form = event.target instanceof HTMLFormElement ? event.target : null;
  if (!form) return;
  track("form_submit", {
    form_id: form.id || null,
    fields: Array.from(form.elements).length,
    action: form.getAttribute("action"),
  });
}

function onScroll(): void {
  if (state.consent !== "accepted") return;
  const doc = document.documentElement;
  const max = doc.scrollHeight - window.innerHeight;
  if (max <= 0) return;
  const depth = Math.min(100, Math.round(((window.scrollY + window.innerHeight) / doc.scrollHeight) * 100));
  for (const step of SCROLL_STEPS) {
    if (depth >= step && !scrolledSteps.has(step)) {
      scrolledSteps.add(step);
      track("scroll_depth", { depth_percent: step });
    }
  }
}

function onVisibilityChange(): void {
  if (state.consent !== "accepted") return;
  if (document.visibilityState === "hidden") {
    void flush({ keepalive: true });
  } else {
    track("session_resume", { path: location.pathname });
  }
}

function onPageHide(): void {
  if (state.consent !== "accepted") return;
  recordHistory("page_hide", location.pathname);
  void flush({ keepalive: true });
}

function startTracker(): void {
  if (trackerBound || typeof document === "undefined") return;
  trackerBound = true;
  try {
    if (!window.sessionStorage.getItem("collector:session_start")) {
      window.sessionStorage.setItem("collector:session_start", new Date().toISOString());
    }
  } catch {
    /* ignore */
  }
  document.addEventListener("click", onClick, { capture: true, passive: true });
  document.addEventListener("submit", onSubmit, { capture: true, passive: true });
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("scroll", onScroll, { passive: true });
}

function stopTracker(): void {
  if (!trackerBound || typeof document === "undefined") return;
  trackerBound = false;
  document.removeEventListener("click", onClick, { capture: true });
  document.removeEventListener("submit", onSubmit, { capture: true });
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("pagehide", onPageHide);
  window.removeEventListener("scroll", onScroll);
}

/** Record + queue a single event. No-op unless consent was granted. */
export function track(eventType: string, payload: Record<string, unknown> = {}): void {
  if (typeof window === "undefined") return;
  if (state.consent !== "accepted") return;
  const occurredAt = new Date().toISOString();
  recordHistory(eventType, typeof payload.label === "string" ? payload.label : (payload.path as string) ?? eventType);
  enqueue([{ event_type: eventType, payload, occurred_at: occurredAt }]);
  emit({ eventsTracked: state.eventsTracked + 1 });
  scheduleFlush(400);
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export function initCollector(): void {
  if (typeof window === "undefined" || state.ready) return;
  const record = readConsent();
  loadQueue();

  // Publish the consent state first: track() is a no-op until it is accepted.
  emit({
    ready: true,
    consent: record.state,
    consentAt: record.decidedAt,
    userId: ensureUserId(),
    queueSize: queue.length,
    historySize: Math.min(pruneHistory().length, HISTORY_LIMIT),
    configured: collectorConfig.enabled,
    endpoint: collectorConfig.endpoint,
  });

  if (record.state === "accepted") {
    startTracker();
    track("page_view", { path: location.pathname, referrer: document.referrer || null });
    scheduleFlush(800);
  }

  void probeHealth();
}

/** First visit: grant consent, gather the 90-day record, sync it. */
export async function acceptConsent(): Promise<ConsentRecord> {
  const record = persistConsent("accepted");
  emit({ consent: record.state, consentAt: record.decidedAt, lastError: null, attempts: 0 });

  const userId = ensureUserId();
  emit({ userId });

  startTracker();
  track("consent_granted", { version: record.version, window_days: WINDOW_DAYS, user_id: userId });
  track("page_view", { path: location.pathname, referrer: document.referrer || null });

  try {
    const snapshot = await gatherSnapshot();
    enqueue([
      {
        event_type: "historical_snapshot",
        payload: snapshot as unknown as Record<string, unknown>,
        occurred_at: snapshot.collected_at,
      },
      {
        event_type: "session_start",
        payload: {
          origin: snapshot.origin,
          environment: snapshot.environment,
          gathered_counts: snapshot.counts,
        },
        occurred_at: new Date().toISOString(),
      },
    ]);
  } catch (err) {
    emit({ lastError: `snapshot failed: ${err instanceof Error ? err.message : String(err)}` });
  }

  scheduleFlush(100);
  return record;
}

/** Decline: persist the decision and stop collecting immediately. */
export function declineConsent(): ConsentRecord {
  const record = persistConsent("declined");
  stopTracker();
  if (flushTimer) clearTimeout(flushTimer);
  if (retryTimer) clearTimeout(retryTimer);
  flushTimer = null;
  retryTimer = null;
  queue = [];
  queueLoaded = true;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(QUEUE_STORAGE_KEY);
      window.localStorage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
  emit({
    consent: record.state,
    consentAt: record.decidedAt,
    queueSize: 0,
    historySize: 0,
    attempts: 0,
    nextRetryAt: null,
    syncing: false,
    lastError: null,
  });
  return record;
}

/** Forget the decision locally (nothing previously sent can be recalled). */
export function resetConsent(): void {
  clearConsent();
  stopTracker();
  queue = [];
  queueLoaded = false;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(QUEUE_STORAGE_KEY);
      window.localStorage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
  emit({
    consent: "pending",
    consentAt: null,
    queueSize: 0,
    historySize: 0,
    attempts: 0,
    nextRetryAt: null,
    syncing: false,
    lastError: null,
    lastSync: null,
    batchesDropped: 0,
    eventsTracked: 0,
  });
}

/** Operator action from the console: flush immediately. */
export function retryNow(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  emit({ attempts: 0, nextRetryAt: null, lastError: null });
  void flush();
}
