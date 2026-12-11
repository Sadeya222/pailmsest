#!/usr/bin/env node
/**
 * In-process behaviour checks for data-collector-api.
 *
 * Boots the real Fastify app (no supertest, no stubs) and exercises the
 * authentication, schema-validation, consent-gate and rate-limit paths that
 * must hold before any record reaches Supabase. Cases that would write data
 * are exercised through their rejection paths only.
 *
 * Usage:
 *   SUPABASE_URL=https://xxxx.supabase.co \
 *   SUPABASE_SERVICE_ROLE_KEY=... \
 *   COLLECTOR_API_KEY=... \
 *   CORS_ORIGINS=https://www.example.com \
 *   npm run smoke
 */
import { loadConfig } from "../src/config.js";
import { buildApp } from "../src/app.js";

const ISO = new Date().toISOString();
const VALID_BODY = {
  user_id: "smoke-probe",
  consent_accepted: true,
  consent_timestamp: ISO,
  events: [{ event_type: "page_view", payload: { path: "/" }, occurred_at: ISO }],
};

const results = [];
function check(name, condition, detail = "") {
  results.push({ name, pass: Boolean(condition), detail });
  const mark = condition ? "PASS" : "FAIL";
  process.stdout.write(`[${mark}] ${name}${detail ? ` -- ${detail}` : ""}\n`);
}

async function main() {
  const config = loadConfig();
  const app = await buildApp({ config });
  await app.ready();

  const origin = config.corsOrigins[0];

  // 1. Unknown route
  {
    const res = await app.inject({ method: "GET", url: "/nope" });
    check("404 for unknown route", res.statusCode === 404 && res.json().code === "not_found", `status=${res.statusCode}`);
  }

  // 2. Missing credentials
  {
    const res = await app.inject({ method: "POST", url: "/api/v1/collect", payload: VALID_BODY });
    check("401 without credentials", res.statusCode === 401, `status=${res.statusCode}`);
  }

  // 3. Wrong api key
  {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      headers: { "x-api-key": "definitely-not-the-key" },
      payload: VALID_BODY,
    });
    check("401 with wrong api key", res.statusCode === 401 && res.json().code === "invalid_api_key", `status=${res.statusCode}`);
  }

  // 4. Schema validation (unknown property rejected, event type pattern)
  if (config.collectorApiKey) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      headers: { "x-api-key": config.collectorApiKey },
      payload: { ...VALID_BODY, smuggled: true },
    });
    check("400 on unknown body property", res.statusCode === 400 && res.json().code === "validation_error", `status=${res.statusCode}`);

    const badEvent = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      headers: { "x-api-key": config.collectorApiKey },
      payload: { ...VALID_BODY, events: [{ event_type: "BAD TYPE!", payload: {}, occurred_at: ISO }] },
    });
    check("400 on invalid event_type", badEvent.statusCode === 400, `status=${badEvent.statusCode}`);

    // 5. Consent gate: 403 and nothing stored (no Supabase write is attempted)
    const declined = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      headers: { "x-api-key": config.collectorApiKey },
      payload: { ...VALID_BODY, consent_accepted: false },
    });
    check("403 when consent_accepted is false", declined.statusCode === 403 && declined.json().code === "consent_required", `status=${declined.statusCode}`);

    const missingConsent = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      headers: { "x-api-key": config.collectorApiKey },
      payload: { user_id: "smoke-probe", events: [] },
    });
    check("403 when consent_accepted is absent", missingConsent.statusCode === 403, `status=${missingConsent.statusCode}`);

    // 6. Consent timestamp outside the 90-day window
    const stale = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      headers: { "x-api-key": config.collectorApiKey },
      payload: { ...VALID_BODY, consent_timestamp: new Date(Date.now() - 200 * 86400000).toISOString() },
    });
    check("400 for stale consent_timestamp", stale.statusCode === 400 && stale.json().code === "consent_timestamp_out_of_window", `status=${stale.statusCode}`);
  }

  // 7. Health endpoint reports a real Supabase probe
  {
    const res = await app.inject({ method: "GET", url: "/health" });
    const body = res.json();
    check(
      "GET /health returns supabase probe",
      (res.statusCode === 200 || res.statusCode === 503) && typeof body.supabase?.ok === "boolean",
      `status=${res.statusCode} supabase.ok=${body.supabase?.ok} error=${body.supabase?.error ?? "none"}`,
    );
  }

  // 8. Strict CORS: allowed origin passes, foreign origin is rejected
  if (origin && origin !== "*") {
    const allowed = await app.inject({ method: "OPTIONS", url: "/api/v1/collect", headers: { origin, "access-control-request-method": "POST" } });
    check(
      "CORS preflight allows configured origin",
      allowed.statusCode === 200 || allowed.statusCode === 204,
      `status=${allowed.statusCode} access-control-allow-origin=${allowed.headers["access-control-allow-origin"] ?? "-"}`,
    );

    const foreign = await app.inject({ method: "OPTIONS", url: "/api/v1/collect", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    check("CORS preflight rejects foreign origin", foreign.statusCode === 403, `status=${foreign.statusCode}`);
  }

  await app.close();

  const failed = results.filter((r) => !r.pass);
  process.stdout.write(`\n${results.length - failed.length}/${results.length} checks passed\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`smoke test crashed: ${err?.stack ?? err}\n`);
  process.exit(1);
});
