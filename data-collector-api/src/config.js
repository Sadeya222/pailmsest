/**
 * Environment loading + validation. Fails fast with an actionable message so
 * a misconfigured server never boots and silently rejects traffic.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(__dirname, "..");
const projectRoot = path.resolve(apiRoot, "..");

// API-local .env wins, then the repository root .env (shared local dev).
dotenv.config({ path: path.join(apiRoot, ".env"), quiet: true });
dotenv.config({ path: path.join(projectRoot, ".env"), quiet: true });

const AUTH_MODES = new Set(["api_key_or_jwt", "api_key", "supabase_jwt"]);

function str(name, fallback = undefined) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw;
}

function int(name, fallback, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) {
    throw new Error(`[config] ${name} must be an integer, received "${raw}"`);
  }
  if (value < min || value > max) {
    throw new Error(`[config] ${name} must be between ${min} and ${max}, received ${value}`);
  }
  return value;
}

function bool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

function list(name, fallback = []) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw
    .split(",")
    .map((entry) => entry.trim().replace(/\/$/, ""))
    .filter(Boolean);
}

export class ConfigError extends Error {
  constructor(issues) {
    super(`Invalid configuration:\n  - ${issues.join("\n  - ")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

export function loadConfig(env = process.env) {
  const issues = [];

  const authMode = str("AUTH_MODE", "api_key_or_jwt");
  if (!AUTH_MODES.has(authMode)) {
    issues.push(`AUTH_MODE must be one of ${[...AUTH_MODES].join(", ")} (got "${authMode}")`);
  }

  const supabaseUrl = str("SUPABASE_URL");
  const serviceRoleKey = str("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl) issues.push("SUPABASE_URL is required");
  else if (!/^https?:\/\//.test(supabaseUrl)) issues.push("SUPABASE_URL must be an http(s) URL");
  if (!serviceRoleKey) issues.push("SUPABASE_SERVICE_ROLE_KEY is required");

  const collectorApiKey = str("COLLECTOR_API_KEY");
  if (authMode === "api_key_or_jwt" || authMode === "api_key") {
    if (!collectorApiKey) issues.push(`COLLECTOR_API_KEY is required when AUTH_MODE=${authMode}`);
    else if (collectorApiKey.length < 16) issues.push("COLLECTOR_API_KEY must be at least 16 characters");
  }

  const allowWildcard = bool("ALLOW_CORS_WILDCARD", false);
  const corsOrigins = list("CORS_ORIGINS", []);
  if (corsOrigins.includes("*") && !allowWildcard) {
    issues.push("CORS_ORIGINS contains '*' -- set ALLOW_CORS_WILDCARD=true to permit it (not recommended)");
  }
  if (corsOrigins.length === 0) issues.push("CORS_ORIGINS must list at least one exact site origin");

  for (const origin of corsOrigins) {
    if (origin === "*") continue;
    try {
      const parsed = new URL(origin);
      if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
        issues.push(`CORS_ORIGINS entry "${origin}" must be an origin only (no path, query or hash)`);
      }
    } catch {
      issues.push(`CORS_ORIGINS entry "${origin}" is not a valid origin`);
    }
  }

  const nodeEnv = str("NODE_ENV", "production");
  const port = int("PORT", 8787, { min: 1, max: 65535 });
  const windowDays = int("WINDOW_DAYS", 90, { min: 1, max: 3650 });

  if (issues.length > 0) throw new ConfigError(issues);

  return Object.freeze({
    nodeEnv,
    isProduction: nodeEnv === "production",
    host: str("HOST", "0.0.0.0"),
    port,
    logLevel: str("LOG_LEVEL", "info"),
    logPretty: bool("LOG_PRETTY", false),

    supabaseUrl: supabaseUrl.replace(/\/$/, ""),
    serviceRoleKey,

    authMode,
    collectorApiKey: collectorApiKey ?? null,
    corsOrigins,
    allowWildcard,

    rateLimitMax: int("RATE_LIMIT_MAX", 300, { min: 1, max: 1_000_000 }),
    rateLimitWindow: str("RATE_LIMIT_WINDOW", "1m"),

    bodyLimitBytes: int("BODY_LIMIT_BYTES", 512 * 1024, { min: 1024, max: 8 * 1024 * 1024 }),
    maxEventsPerRequest: int("MAX_EVENTS_PER_REQUEST", 500, { min: 1, max: 10_000 }),

    windowDays,
    retentionDays: int("RETENTION_DAYS", windowDays, { min: 1, max: 3650 }),
    pruneIntervalMs: int("PRUNE_INTERVAL_MS", 6 * 60 * 60 * 1000, { min: 0, max: 7 * 24 * 60 * 60 * 1000 }),
    maxClockSkewMs: int("MAX_CLOCK_SKEW_MS", 5 * 60 * 1000, { min: 0, max: 24 * 60 * 60 * 1000 }),

    ipHashPepper: str("IP_HASH_PEPPER", "") || null,
    trustProxy: bool("TRUST_PROXY", true),
    shutdownTimeoutMs: int("SHUTDOWN_TIMEOUT_MS", 10_000, { min: 1000, max: 120_000 }),
    baseUrl: str("BASE_URL", `http://127.0.0.1:${port}`).replace(/\/$/, ""),
    verifyUserId: str("VERIFY_USER_ID", ""),
  });
}
