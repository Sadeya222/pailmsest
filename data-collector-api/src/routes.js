/**
 * HTTP routes: POST /api/v1/collect and GET /health.
 */
import { filterEventsByWindow, chunk, hashIp, parseTimestamp } from "./window.js";
import { pingSupabase } from "./supabase.js";
import { DAY_MS } from "./window.js";

const ISO_PATTERN =
  "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,6})?(Z|[+-]\\d{2}:\\d{2})$";
const EVENT_TYPE_PATTERN = "^[a-z0-9][a-z0-9_.:-]{0,63}$";
const USER_ID_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$";

const SERVICE_VERSION = "1.0.0";

function schemas(config) {
  return {
    body: {
      type: "object",
      additionalProperties: false,
      required: ["user_id", "events"],
      properties: {
        user_id: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          pattern: USER_ID_PATTERN,
          description: "Stable first-party identifier for the browser (anonymous or Supabase user id).",
        },
        consent_accepted: {
          type: "boolean",
          description: "Must be true or the request is rejected with 403 and nothing is stored.",
        },
        consent_timestamp: {
          type: "string",
          minLength: 20,
          maxLength: 40,
          pattern: ISO_PATTERN,
          description: "ISO-8601 timestamp of the consent decision.",
        },
        events: {
          type: "array",
          maxItems: config.maxEventsPerRequest,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["event_type", "occurred_at"],
            properties: {
              event_type: { type: "string", minLength: 1, maxLength: 64, pattern: EVENT_TYPE_PATTERN },
              payload: { type: "object" },
              occurred_at: { type: "string", minLength: 20, maxLength: 40, pattern: ISO_PATTERN },
            },
          },
        },
      },
    },
  };
}

export async function registerRoutes(app, { config, supabase, log }) {
  const bodySchema = schemas(config);

  app.get(
    "/health",
    {
      schema: {
        response: {
          200: {
            type: "object",
            properties: {
              status: { type: "string" },
              service: { type: "string" },
              version: { type: "string" },
              uptime_s: { type: "number" },
              started_at: { type: "string" },
              checked_at: { type: "string" },
              window_days: { type: "integer" },
              supabase: {
                type: "object",
                properties: {
                  ok: { type: "boolean" },
                  latency_ms: { type: "integer" },
                  error: { type: ["string", "null"] },
                },
              },
            },
          },
          503: {
            type: "object",
            properties: {
              status: { type: "string" },
              service: { type: "string" },
              version: { type: "string" },
              uptime_s: { type: "number" },
              started_at: { type: "string" },
              checked_at: { type: "string" },
              window_days: { type: "integer" },
              supabase: {
                type: "object",
                properties: {
                  ok: { type: "boolean" },
                  latency_ms: { type: "integer" },
                  error: { type: ["string", "null"] },
                },
              },
            },
          },
        },
      },
      config: { rateLimit: { max: Math.max(config.rateLimitMax, 120), timeWindow: config.rateLimitWindow } },
    },
    async (request, reply) => {
      const supabaseHealth = await pingSupabase(supabase);
      const payload = {
        status: supabaseHealth.ok ? "ok" : "degraded",
        service: "data-collector-api",
        version: SERVICE_VERSION,
        uptime_s: Math.round(process.uptime() * 1000) / 1000,
        started_at: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        checked_at: new Date().toISOString(),
        window_days: config.windowDays,
        supabase: {
          ok: supabaseHealth.ok,
          latency_ms: supabaseHealth.latency_ms,
          error: supabaseHealth.error,
        },
      };

      if (!supabaseHealth.ok) {
        log.error({ supabase: payload.supabase, request_id: request.id }, "health check: supabase unreachable");
        return reply.code(503).send(payload);
      }
      return reply.send(payload);
    },
  );

  app.get(
    "/api/v1/health",
    { config: { rateLimit: { max: Math.max(config.rateLimitMax, 120), timeWindow: config.rateLimitWindow } } },
    async (request, reply) => reply.redirect("/health"),
  );

  app.post(
    "/api/v1/collect",
    {
      onRequest: [app.authenticator],
      schema: bodySchema,
      bodyLimit: config.bodyLimitBytes,
    },
    async (request, reply) => {
      const body = request.body;
      const userId = body.user_id;

      // --- 1. Consent gate -------------------------------------------------
      if (body.consent_accepted !== true) {
        log.warn(
          { request_id: request.id, user_id: userId, auth: request.auth?.method, reason: "consent_not_granted" },
          "collect rejected: consent not granted",
        );
        return reply.code(403).send({
          status: "forbidden",
          code: "consent_required",
          message: "consent_accepted must be true. No activity data was stored.",
          request_id: request.id,
        });
      }

      // A verified JWT may only write records for its own subject.
      if (request.auth?.method === "supabase_jwt" && request.auth.subject !== userId) {
        log.warn(
          { request_id: request.id, subject: request.auth.subject, user_id: userId, reason: "user_id_mismatch" },
          "collect rejected: user_id does not match token subject",
        );
        return reply.code(403).send({
          status: "forbidden",
          code: "user_id_mismatch",
          message: "user_id must match the authenticated Supabase user id.",
          request_id: request.id,
        });
      }

      const now = Date.now();
      const windowStart = now - config.windowDays * DAY_MS;

      // --- 2. Consent timestamp validation ---------------------------------
      let consentTimestamp = now;
      if (body.consent_timestamp !== undefined) {
        const parsed = parseTimestamp(body.consent_timestamp);
        if (parsed === null) {
          return reply.code(400).send({
            status: "failed",
            code: "invalid_consent_timestamp",
            message: "consent_timestamp must be a valid ISO-8601 timestamp.",
            request_id: request.id,
          });
        }
        if (parsed > now + config.maxClockSkewMs || parsed < windowStart) {
          return reply.code(400).send({
            status: "failed",
            code: "consent_timestamp_out_of_window",
            message: `consent_timestamp must be within the past ${config.windowDays} days and not in the future.`,
            request_id: request.id,
          });
        }
        consentTimestamp = parsed;
      }

      // --- 3. Filter events to the 90-day window ---------------------------
      const { accepted, dropped } = filterEventsByWindow(body.events ?? [], {
        windowDays: config.windowDays,
        maxSkewMs: config.maxClockSkewMs,
        now,
      });
      const droppedCount = dropped.invalid + dropped.out_of_window + dropped.future;

      // --- 4. Persist consent receipt + activity rows ----------------------
      const userAgent = request.headers["user-agent"];
      const ipHash = hashIp(request.ip, config.ipHashPepper);

      try {
        const { error: consentError } = await supabase.from("user_consents").insert({
          user_id: userId,
          consent_accepted: true,
          consent_timestamp: new Date(consentTimestamp).toISOString(),
          ip_hash: ipHash,
          user_agent: typeof userAgent === "string" ? userAgent.slice(0, 512) : null,
        });
        if (consentError) {
          log.error(
            { request_id: request.id, code: consentError.code, detail: consentError.message },
            "failed to write consent receipt",
          );
          throw new Error(`consent insert failed: ${consentError.message}`);
        }

        let inserted = 0;
        for (const batch of chunk(accepted, 500)) {
          const rows = batch.map((event) => ({
            user_id: userId,
            event_type: event.event_type,
            payload: event.payload,
            occurred_at: event.occurred_at,
          }));
          const { error: activityError, data } = await supabase
            .from("user_activity_logs")
            .insert(rows, { count: "exact" });
          if (activityError) {
            log.error(
              { request_id: request.id, batch_size: rows.length, code: activityError.code, detail: activityError.message },
              "failed to write activity batch",
            );
            throw new Error(`activity insert failed: ${activityError.message}`);
          }
          inserted += Array.isArray(data) ? data.length : rows.length;
        }

        if (droppedCount > 0) {
          log.warn(
            { request_id: request.id, user_id: userId, dropped, window_days: config.windowDays },
            "events dropped outside the retention window",
          );
        }

        log.info(
          {
            request_id: request.id,
            user_id: userId,
            auth: request.auth?.method,
            inserted_count: inserted,
            dropped_count: droppedCount,
            consent_timestamp: new Date(consentTimestamp).toISOString(),
          },
          "collect stored",
        );

        return reply.code(201).send({
          status: "stored",
          inserted_count: inserted,
          dropped_count: droppedCount,
          dropped,
          consent_recorded: true,
          window_days: config.windowDays,
          stored_at: new Date().toISOString(),
          request_id: request.id,
        });
      } catch (err) {
        log.error({ request_id: request.id, err }, "collect failed to store records");
        return reply.code(500).send({
          status: "error",
          code: "storage_failure",
          message: "Records could not be written to Supabase. Retry with backoff.",
          request_id: request.id,
        });
      }
    },
  );
}
