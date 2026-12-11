#!/usr/bin/env node
/**
 * Live end-to-end verification against the *running* API and the real
 * Supabase project. Nothing is mocked: every check performs an HTTP request
 * against BASE_URL and reads the resulting rows back out of Supabase with the
 * service role.
 *
 * Checks
 *   1. GET  /health                     -> 200 and supabase.ok === true
 *   2. POST /api/v1/collect (accepted)  -> 201 stored, rows readable in Supabase
 *   3. Consent receipt row              -> readable in user_consents
 *   4. Post without api key             -> 401
 *   5. Consent declined                 -> 403 and no activity rows written
 *   6. Event older than 90 days         -> dropped_count >= 1, inserted_count 0
 *
 * The probe writes real machine facts (not invented values) under a unique
 * user_id, then removes only the rows it created unless --keep is passed.
 *
 * Usage:  npm run verify [-- --keep]
 */
import crypto from "node:crypto";
import os from "node:os";
import process from "node:process";
import { createClient } from "@supabase/supabase-js";
import { loadConfig } from "../src/config.js";

const keep = process.argv.includes("--keep");
const checks = [];
const record = (name, pass, detail) => {
  checks.push({ name, pass, detail });
  process.stdout.write(`[${pass ? "PASS" : "FAIL"}] ${name}${detail ? ` -- ${detail}` : ""}\n`);
};

function requireEnv(config, key) {
  const value = config[key];
  if (!value) {
    process.stderr.write(`\nMissing ${key} in data-collector-api/.env (see .env.example).\n\n`);
    process.exit(78);
  }
  return value;
}

async function main() {
  const config = loadConfig();
  requireEnv(config, "collectorApiKey");
  requireEnv(config, "supabaseUrl");
  requireEnv(config, "serviceRoleKey");

  const baseUrl = config.baseUrl;
  const headers = { "content-type": "application/json", "x-api-key": config.collectorApiKey };
  const probeId = crypto.randomUUID();
  const userId = config.verifyUserId || `verify-${os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, "-")}-${probeId.slice(0, 8)}`;
  const now = new Date().toISOString();

  process.stdout.write(`\nVerifying ${baseUrl}\n  user_id: ${userId}\n  probe:   ${probeId}\n\n`);

  const supabase = createClient(config.supabaseUrl, config.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "x-application-name": "data-collector-api-verify" } },
  });

  // ---- 1. health -------------------------------------------------------
  let healthOk = false;
  try {
    const started = Date.now();
    const res = await fetch(`${baseUrl}/health`, { headers: { accept: "application/json" } });
    const body = await res.json();
    const elapsed = Date.now() - started;
    healthOk = res.status === 200 && body?.supabase?.ok === true;
    record(
      "GET /health reachable with live Supabase",
      healthOk,
      `status=${res.status} supabase.ok=${body?.supabase?.ok} latency=${body?.supabase?.latency_ms}ms rtt=${elapsed}ms${body?.supabase?.error ? ` error=${body.supabase.error}` : ""}`,
    );
  } catch (err) {
    record("GET /health reachable with live Supabase", false, `${err.message} (is the API running at ${baseUrl}?)`);
  }

  // ---- 2. accepted collect --------------------------------------------
  const payload = {
    user_id: userId,
    consent_accepted: true,
    consent_timestamp: now,
    events: [
      {
        event_type: "verify.probe",
        payload: {
          probe_id: probeId,
          source: "scripts/verify-live.mjs",
          node: process.version,
          platform: `${os.platform()}-${os.arch()}`,
          hostname: os.hostname(),
          cpus: os.cpus().length,
          total_mem_bytes: os.totalmem(),
          free_mem_bytes: os.freemem(),
          load_avg_1m: Number(os.loadavg()[0].toFixed(2)),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          observed_at: now,
          api_uptime_s: Math.round(process.uptime()),
        },
        occurred_at: now,
      },
      {
        event_type: "verify.probe_window_edge",
        payload: { probe_id: probeId, note: "occurred 1 day ago, inside the 90-day window" },
        occurred_at: new Date(Date.now() - 86400000).toISOString(),
      },
    ],
  };

  let insertedCount = 0;
  try {
    const res = await fetch(`${baseUrl}/api/v1/collect`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    insertedCount = body?.inserted_count ?? 0;
    record(
      "POST /api/v1/collect returns 201 stored",
      res.status === 201 && body?.status === "stored" && insertedCount === 2,
      `status=${res.status} inserted_count=${insertedCount} request_id=${body?.request_id ?? "-"}`,
    );
  } catch (err) {
    record("POST /api/v1/collect returns 201 stored", false, err.message);
  }

  // ---- 3. rows really exist in Supabase --------------------------------
  try {
    const { data, error } = await supabase
      .from("user_activity_logs")
      .select("id, event_type, occurred_at, ingested_at, payload")
      .eq("user_id", userId)
      .eq("event_type", "verify.probe")
      .limit(5);
    if (error) throw new Error(error.message);
    const row = data?.find((r) => r.payload?.probe_id === probeId);
    record(
      "activity row readable from Supabase user_activity_logs",
      Boolean(row),
      `rows=${data?.length ?? 0}${row ? ` ingested_at=${row.ingested_at} occurred_at=${row.occurred_at}` : ""}`,
    );
  } catch (err) {
    record("activity row readable from Supabase user_activity_logs", false, err.message);
  }

  try {
    const { data, error } = await supabase
      .from("user_consents")
      .select("id, consent_accepted, consent_timestamp, ip_hash, user_agent, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1);
    if (error) throw new Error(error.message);
    const row = data?.[0];
    record(
      "consent receipt readable from Supabase user_consents",
      Boolean(row) && row.consent_accepted === true,
      row ? `accepted=${row.consent_accepted} ip_hash=${row.ip_hash ? `${row.ip_hash.slice(0, 12)}…` : "null"} ua=${(row.user_agent ?? "none").slice(0, 40)}` : "no row",
    );
  } catch (err) {
    record("consent receipt readable from Supabase user_consents", false, err.message);
  }

  // ---- 4. unauthenticated request is rejected --------------------------
  try {
    const res = await fetch(`${baseUrl}/api/v1/collect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    record("missing api key is rejected with 401", res.status === 401, `status=${res.status} code=${body?.code ?? "-"}`);
  } catch (err) {
    record("missing api key is rejected with 401", false, err.message);
  }

  // ---- 5. declined consent stores nothing ------------------------------
  const declineUserId = `${userId}-declined`;
  try {
    const res = await fetch(`${baseUrl}/api/v1/collect`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: declineUserId,
        consent_accepted: false,
        consent_timestamp: now,
        events: payload.events,
      }),
    });
    const body = await res.json().catch(() => ({}));
    const { count } = await supabase
      .from("user_activity_logs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", declineUserId);
    record(
      "declined consent returns 403 and stores no activity",
      res.status === 403 && (count ?? 0) === 0,
      `status=${res.status} code=${body?.code ?? "-"} rows=${count ?? 0}`,
    );
  } catch (err) {
    record("declined consent returns 403 and stores no activity", false, err.message);
  }

  // ---- 6. events outside the 90-day window are dropped -----------------
  const staleUserId = `${userId}-stale`;
  try {
    const res = await fetch(`${baseUrl}/api/v1/collect`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        user_id: staleUserId,
        consent_accepted: true,
        consent_timestamp: now,
        events: [
          { event_type: "verify.stale", payload: { probe_id: probeId }, occurred_at: new Date(Date.now() - 200 * 86400000).toISOString() },
        ],
      }),
    });
    const body = await res.json().catch(() => ({}));
    const { count } = await supabase
      .from("user_activity_logs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", staleUserId);
    record(
      "event older than 90 days is dropped, not stored",
      res.status === 201 && body?.dropped?.out_of_window === 1 && (count ?? 0) === 0,
      `status=${res.status} dropped=${JSON.stringify(body?.dropped ?? {})} rows=${count ?? 0}`,
    );
  } catch (err) {
    record("event older than 90 days is dropped, not stored", false, err.message);
  }

  // ---- cleanup: only rows this run created -----------------------------
  if (!keep) {
    const users = [userId, declineUserId, staleUserId];
    for (const uid of users) {
      const { error } = await supabase.from("user_activity_logs").delete().eq("user_id", uid);
      if (error) process.stdout.write(`[warn] cleanup activity ${uid}: ${error.message}\n`);
      const { error: consentError } = await supabase.from("user_consents").delete().eq("user_id", uid);
      if (consentError) process.stdout.write(`[warn] cleanup consent ${uid}: ${consentError.message}\n`);
    }
    process.stdout.write(`\nCleaned up probe rows for ${users.length} user_id(s). Pass --keep to retain them.\n`);
  }

  const failed = checks.filter((c) => !c.pass);
  process.stdout.write(`\n${checks.length - failed.length}/${checks.length} live checks passed\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`\nverify-live crashed: ${err?.stack ?? err}\n`);
  process.exit(1);
});
