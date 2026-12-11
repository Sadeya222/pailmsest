/**
 * Fastify application factory: plugins, hooks, error handling, routes.
 * Exported separately from server.js so it can be smoke-tested in-process.
 */
import crypto from "node:crypto";
import Fastify, { LogController } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { createLogger } from "./logger.js";
import { createSupabaseClient } from "./supabase.js";
import { createAuthenticator } from "./auth.js";
import { registerRoutes } from "./routes.js";

export async function buildApp({ config, logger, supabase } = {}) {
  if (!config) throw new Error("buildApp requires a config object");

  const log = logger ?? createLogger(config);
  const client = supabase ?? createSupabaseClient(config);

  const app = Fastify({
    loggerInstance: log,
    bodyLimit: config.bodyLimitBytes,
    trustProxy: config.trustProxy,
    logController: new LogController({ disableRequestLogging: true }),
    routerOptions: { ignoreTrailingSlash: true, caseSensitive: true },
    requestIdHeader: false,
    genReqId: () => crypto.randomUUID(),
    ajv: { customOptions: { removeAdditional: false, coerceTypes: true, allErrors: true } },
  });

  app.decorate("config", config);
  app.decorate("supabase", client);
  app.decorate("authenticator", createAuthenticator({ config, supabase: client, log: app.log }));

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    referrerPolicy: { policy: "no-referrer" },
  });

  await app.register(cors, {
    origin(origin, callback) {
      // Non-browser clients (curl, the verify script) send no Origin header.
      if (!origin) return callback(null, true);
      const normalized = origin.replace(/\/$/, "");
      const allowed = config.allowWildcard
        ? config.corsOrigins.includes("*") || config.corsOrigins.includes(normalized)
        : config.corsOrigins.includes(normalized);
      if (!allowed) {
        app.log.warn({ origin: normalized }, "cors origin rejected");
        const rejection = new Error(`Origin ${normalized} is not allowed`);
        rejection.statusCode = 403;
        rejection.code = "origin_not_allowed";
        return callback(rejection, false);
      }
      return callback(null, true);
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["content-type", "x-api-key", "authorization", "x-requested-with"],
    exposedHeaders: ["x-request-id"],
    maxAge: 600,
    credentials: false,
  });

  await app.register(rateLimit, {
    global: true,
    max: config.rateLimitMax,
    timeWindow: config.rateLimitWindow,
    addHeaders: {
      "x-ratelimit-limit": true,
      "x-ratelimit-remaining": true,
      "x-ratelimit-reset": true,
      "retry-after": true,
    },
    keyGenerator: (request) => request.ip,
    errorResponseBuilder: (request, context) => ({
      status: "error",
      code: "rate_limited",
      message: `Rate limit exceeded. Retry after ${Math.ceil(context.ttl / 1000)}s.`,
      limit: context.max,
      request_id: request.id,
    }),
  });

  app.addHook("onRequest", async (request) => {
    request.startedAt = process.hrtime.bigint();
  });

  app.addHook("onResponse", async (request, reply) => {
    const durationMs = request.startedAt
      ? Number(process.hrtime.bigint() - request.startedAt) / 1e6
      : null;
    request.log.info(
      {
        request_id: request.id,
        method: request.method,
        route: request.routeOptions?.url ?? request.url,
        status: reply.statusCode,
        duration_ms: durationMs === null ? null : Math.round(durationMs * 100) / 100,
        auth: request.auth?.method ?? null,
        user_id: request.body?.user_id ?? null,
      },
      "request completed",
    );
  });

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({
      status: "error",
      code: "not_found",
      message: `Route ${request.method} ${request.url} not found.`,
      request_id: request.id,
    }),
  );

  app.setErrorHandler((error, request, reply) => {
    const status = typeof error.statusCode === "number" ? error.statusCode : 500;
    const requestId = request.id;

    if (error.validation) {
      request.log.warn(
        { request_id: requestId, validation: error.validation, message: error.message },
        "request schema validation failed",
      );
      return reply.code(400).send({
        status: "failed",
        code: "validation_error",
        message: error.message,
        details: error.validation.map((entry) => ({
          instancePath: entry.instancePath,
          message: entry.message,
          keyword: entry.keyword,
        })),
        request_id: requestId,
      });
    }

    if (status === 429) {
      return reply.code(429).send({
        status: "error",
        code: "rate_limited",
        message: error.message,
        request_id: requestId,
      });
    }

    if (status === 413) {
      return reply.code(413).send({
        status: "error",
        code: "payload_too_large",
        message: `Request body exceeds ${app.config.bodyLimitBytes} bytes.`,
        request_id: requestId,
      });
    }

    // CORS rejections arrive as plain errors with statusCode 403 from @fastify/cors.
    if (status === 403 && /not allowed/i.test(error.message)) {
      request.log.warn({ request_id: requestId, message: error.message }, "cors rejection");
      return reply.code(403).send({
        status: "forbidden",
        code: "origin_not_allowed",
        message: "This origin is not permitted to call the collector API.",
        request_id: requestId,
      });
    }

    if (status >= 500) {
      request.log.error({ request_id: requestId, err: error }, "unhandled server error");
      return reply.code(500).send({
        status: "error",
        code: "internal_error",
        message: "Internal server error.",
        request_id: requestId,
      });
    }

    return reply.code(status).send({
      status: "error",
      code: error.code ?? "request_error",
      message: error.message,
      request_id: requestId,
    });
  });

  // Retention: drop anything older than the 90-day window on a schedule.
  let pruneTimer = null;
  async function runPrune() {
    try {
      const cutoff = new Date(Date.now() - config.retentionDays * 86_400_000).toISOString();
      const { data, error } = await client
        .from("user_activity_logs")
        .delete()
        .lt("occurred_at", cutoff)
        .select("id");
      if (error) {
        app.log.error({ code: error.code, detail: error.message }, "retention prune failed");
        return;
      }
      const removed = Array.isArray(data) ? data.length : 0;
      app.log.info({ removed, cutoff, retention_days: config.retentionDays }, "retention prune complete");
    } catch (err) {
      app.log.error({ err }, "retention prune threw");
    }
  }

  app.addHook("onReady", async () => {
    if (config.pruneIntervalMs > 0) {
      pruneTimer = setInterval(runPrune, config.pruneIntervalMs);
      pruneTimer.unref();
      app.log.info(
        { retention_days: config.retentionDays, interval_ms: config.pruneIntervalMs },
        "retention prune scheduled",
      );
    }
  });

  app.addHook("onClose", async () => {
    if (pruneTimer) clearInterval(pruneTimer);
  });

  await registerRoutes(app, { config, supabase: client, log: app.log });

  return app;
}
