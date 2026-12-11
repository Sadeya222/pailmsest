/**
 * Collector configuration, read once at module load from the public env vars.
 * Only NEXT_PUBLIC_* values are available in the browser bundle.
 */

export const CONSENT_STORAGE_KEY = "ai_training_consent";
export const CONSENT_COOKIE_NAME = "ai_training_consent";
export const QUEUE_STORAGE_KEY = "collector:queue";
export const HISTORY_STORAGE_KEY = "collector:history";
export const USER_ID_STORAGE_KEY = "collector:user_id";
export const CONSENT_VERSION = 1;

/** Retention window mirrored by the API and the Supabase migration. */
export const WINDOW_DAYS = 90;

const rawEndpoint = (process.env.NEXT_PUBLIC_COLLECTOR_ENDPOINT ?? "").trim().replace(/\/+$/, "");
const rawApiKey = (process.env.NEXT_PUBLIC_COLLECTOR_API_KEY ?? "").trim();

export const collectorConfig = Object.freeze({
  endpoint: rawEndpoint,
  apiKey: rawApiKey,
  enabled: rawEndpoint.length > 0,
  windowDays: WINDOW_DAYS,
});

/** localStorage keys the collector owns -- never gathered or re-sent. */
export const INTERNAL_KEYS: ReadonlySet<string> = new Set([
  QUEUE_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
  USER_ID_STORAGE_KEY,
]);
