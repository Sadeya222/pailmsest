/**
 * Gathers the real, first-party record this domain already holds: localStorage,
 * sessionStorage, non-HttpOnly cookies, IndexedDB databases and the recorded
 * interaction history. Everything is read locally -- nothing leaves the browser
 * until the caller POSTs the snapshot to the collector API.
 */
import { CONSENT_COOKIE_NAME, HISTORY_STORAGE_KEY, INTERNAL_KEYS, WINDOW_DAYS } from "./config";

const MAX_ITEMS_PER_SOURCE = 60;
const PREVIEW_LENGTH = 120;
const HISTORY_LIMIT = 400;

export interface StorageItem {
  key: string;
  size: number;
  preview: string;
}

export interface CookieItem {
  name: string;
  size: number;
  preview: string;
}

export interface StoreSummary {
  name: string;
  count: number | null;
  keyPath: string | null;
}

export interface DatabaseSummary {
  name: string;
  version: number | null;
  stores: StoreSummary[];
}

export interface HistoryItem {
  at: string;
  type: string;
  detail: string;
}

export interface EnvironmentFacts {
  origin: string;
  path: string;
  referrer: string;
  user_agent: string;
  language: string;
  languages: string[];
  timezone: string;
  viewport: string;
  screen: string;
  device_pixel_ratio: number;
  cookies_enabled: boolean;
  online: boolean;
  navigation_type: string;
  dom_interactive_ms: number | null;
  session_started_at: string | null;
}

export interface Snapshot {
  collected_at: string;
  window_days: number;
  origin: string;
  counts: {
    local_storage: number;
    session_storage: number;
    cookies: number;
    indexeddb_databases: number;
    history: number;
  };
  local_storage: StorageItem[];
  session_storage: StorageItem[];
  cookies: CookieItem[];
  indexeddb: DatabaseSummary[];
  history: HistoryItem[];
  environment: EnvironmentFacts;
  notes: string[];
}

function truncate(value: string, length = PREVIEW_LENGTH): string {
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

function readStorage(storage: Storage, skipInternal: boolean): StorageItem[] {
  const items: StorageItem[] = [];
  try {
    for (let i = 0; i < storage.length && items.length < MAX_ITEMS_PER_SOURCE; i += 1) {
      const key = storage.key(i);
      if (key === null) continue;
      if (skipInternal && (INTERNAL_KEYS.has(key) || key.startsWith("collector:"))) continue;
      let value = "";
      try {
        value = storage.getItem(key) ?? "";
      } catch {
        continue;
      }
      items.push({ key, size: value.length, preview: truncate(value) });
    }
  } catch (err) {
    console.warn("[collector] storage read failed", err);
  }
  return items.sort((a, b) => b.size - a.size);
}

function readCookies(): CookieItem[] {
  const items: CookieItem[] = [];
  try {
    for (const part of document.cookie.split("; ")) {
      if (!part) continue;
      const separator = part.indexOf("=");
      const name = separator === -1 ? part : part.slice(0, separator);
      const value = separator === -1 ? "" : part.slice(separator + 1);
      if (INTERNAL_KEYS.has(name)) continue;
      items.push({ name, size: value.length, preview: name === CONSENT_COOKIE_NAME ? value : truncate(value) });
    }
  } catch (err) {
    console.warn("[collector] cookie read failed", err);
  }
  return items.sort((a, b) => b.size - a.size).slice(0, MAX_ITEMS_PER_SOURCE);
}

async function readIndexedDb(): Promise<{ databases: DatabaseSummary[]; note: string | null }> {
  if (typeof indexedDB === "undefined") return { databases: [], note: "indexedDB unavailable in this browser" };

  let list: IDBDatabaseInfo[];
  try {
    if (typeof indexedDB.databases !== "function") {
      return { databases: [], note: "indexedDB.databases() unsupported; database names cannot be enumerated" };
    }
    list = await withTimeout(indexedDB.databases(), 2000, []);
  } catch (err) {
    return { databases: [], note: `indexedDB enumeration failed: ${err instanceof Error ? err.message : String(err)}` };
  }

  const summaries: DatabaseSummary[] = [];
  for (const info of list.slice(0, MAX_ITEMS_PER_SOURCE)) {
    if (!info?.name) continue;
    const summary: DatabaseSummary = { name: info.name, version: info.version ?? null, stores: [] };
    try {
      const db = await withTimeout<IDBDatabase | null>(
        new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(info.name as string);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error("open failed"));
          request.onblocked = () => reject(new Error("blocked"));
        }),
        2000,
        null,
      );
      if (db) {
        for (const storeName of Array.from(db.objectStoreNames).slice(0, 20)) {
          const count = await withTimeout(
            new Promise<number | null>((resolve) => {
              try {
                const tx = db.transaction(storeName, "readonly");
                const request = tx.objectStore(storeName).count();
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => resolve(null);
              } catch {
                resolve(null);
              }
            }),
            1500,
            null,
          );
          let keyPath: string | null = null;
          try {
            const tx = db.transaction(storeName, "readonly");
            const keyPathRaw = tx.objectStore(storeName).keyPath;
            keyPath = typeof keyPathRaw === "string" ? keyPathRaw : Array.isArray(keyPathRaw) ? keyPathRaw.join(",") : null;
          } catch {
            keyPath = null;
          }
          summary.stores.push({ name: storeName, count, keyPath });
        }
        db.close();
      }
    } catch (err) {
      summary.stores.push({ name: "(unreadable)", count: null, keyPath: err instanceof Error ? err.message : null });
    }
    summaries.push(summary);
  }

  return { databases: summaries, note: null };
}

export function readHistory(): HistoryItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as HistoryItem[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item.at === "string" && typeof item.type === "string");
  } catch {
    return [];
  }
}

function readEnvironment(): EnvironmentFacts {
  const nav = typeof navigator !== "undefined" ? navigator : null;
  const doc = typeof document !== "undefined" ? document : null;
  const navTiming = typeof performance !== "undefined" && "getEntriesByType" in performance
    ? (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)
    : undefined;

  return {
    origin: typeof location !== "undefined" ? location.origin : "",
    path: typeof location !== "undefined" ? location.pathname + location.search : "",
    referrer: doc?.referrer ?? "",
    user_agent: nav?.userAgent ?? "",
    language: nav?.language ?? "",
    languages: nav?.languages ? Array.from(nav.languages).slice(0, 10) : [],
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
    viewport: typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : "",
    screen: typeof screen !== "undefined" ? `${screen.width}x${screen.height}` : "",
    device_pixel_ratio: typeof window !== "undefined" ? window.devicePixelRatio : 1,
    cookies_enabled: nav?.cookieEnabled ?? false,
    online: nav?.onLine ?? true,
    navigation_type: navTiming?.type ?? "unknown",
    dom_interactive_ms: navTiming ? Math.round(navTiming.domInteractive) : null,
    session_started_at: readSessionStart(),
  };
}

function readSessionStart(): string | null {
  try {
    return window.sessionStorage.getItem("collector:session_start");
  } catch {
    return null;
  }
}

/**
 * Build the full snapshot of first-party data currently on this origin.
 * Never throws: every source degrades to an empty list with a note.
 */
export async function gatherSnapshot(): Promise<Snapshot> {
  const notes: string[] = [];
  const local = typeof window !== "undefined" ? readStorage(window.localStorage, true) : [];
  const session = typeof window !== "undefined" ? readStorage(window.sessionStorage, true) : [];
  const cookies = typeof document !== "undefined" ? readCookies() : [];
  const { databases, note } = await readIndexedDb();
  if (note) notes.push(note);
  const history = readHistory().slice(-HISTORY_LIMIT);

  if (typeof window !== "undefined" && window.localStorage.length === 0) {
    notes.push("localStorage is empty on this origin");
  }

  return {
    collected_at: new Date().toISOString(),
    window_days: WINDOW_DAYS,
    origin: typeof location !== "undefined" ? location.origin : "",
    counts: {
      local_storage: local.length,
      session_storage: session.length,
      cookies: cookies.length,
      indexeddb_databases: databases.length,
      history: history.length,
    },
    local_storage: local,
    session_storage: session,
    cookies,
    indexeddb: databases,
    history,
    environment: readEnvironment(),
    notes,
  };
}
