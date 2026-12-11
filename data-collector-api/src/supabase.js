/**
 * Supabase service-role client. Auth is disabled for the browser: this client
 * is only ever constructed on the server from server-side env vars.
 */
import { createClient } from "@supabase/supabase-js";

export function createSupabaseClient(config) {
  const client = createClient(config.supabaseUrl, config.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: "data-collector-api",
    },
    global: {
      headers: { "x-application-name": "data-collector-api" },
      fetch: (resource, init) => fetch(resource, { ...init, signal: AbortSignal.timeout(15_000) }),
    },
  });

  return client;
}

/** Lightweight, real connectivity probe used by GET /health. */
export async function pingSupabase(supabase) {
  const startedAt = performance.now();
  try {
    const { error, data } = await supabase.from("user_consents").select("id").limit(1);
    const latencyMs = Math.round(performance.now() - startedAt);
    if (error) {
      return { ok: false, latency_ms: latencyMs, error: error.message ?? "unknown supabase error", code: error.code ?? null };
    }
    return { ok: true, latency_ms: latencyMs, error: null, code: null, sample_rows: Array.isArray(data) ? data.length : 0 };
  } catch (err) {
    return {
      ok: false,
      latency_ms: Math.round(performance.now() - startedAt),
      error: err instanceof Error ? err.message : String(err),
      code: null,
    };
  }
}
