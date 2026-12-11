/**
 * Request authentication.
 *
 *  1. `x-api-key` compared in constant time against COLLECTOR_API_KEY, or
 *  2. `Authorization: Bearer <supabase access token>` verified against the
 *     Supabase Auth service (real JWT verification, not a local decode).
 *
 * Runs as an `onRequest` hook so authentication always precedes JSON schema
 * validation and body parsing of untrusted input.
 */
import crypto from "node:crypto";

const API_KEY_HEADER = "x-api-key";

function sha256(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

/** Constant-time string comparison that tolerates differing lengths. */
export function timingSafeEqualString(a, b) {
  const left = sha256(String(a ?? ""));
  const right = sha256(String(b ?? ""));
  return crypto.timingSafeEqual(left, right);
}

function bearerToken(request) {
  const header = request.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

export function createAuthenticator({ config, supabase, log }) {
  const acceptsApiKey = config.authMode === "api_key_or_jwt" || config.authMode === "api_key";
  const acceptsJwt = config.authMode === "api_key_or_jwt" || config.authMode === "supabase_jwt";

  async function authenticate(request, reply) {
    const rawApiKey = request.headers[API_KEY_HEADER];
    const apiKey = Array.isArray(rawApiKey) ? rawApiKey[0] : rawApiKey;
    const token = bearerToken(request);

    if (acceptsApiKey && typeof apiKey === "string" && apiKey.length > 0) {
      if (config.collectorApiKey && timingSafeEqualString(apiKey, config.collectorApiKey)) {
        request.auth = { method: "api_key", subject: null };
        return;
      }
      log.warn({ request_id: request.id }, "rejected api key");
      return reply.code(401).send({
        status: "unauthorized",
        code: "invalid_api_key",
        message: "The x-api-key header is missing or does not match this deployment.",
        request_id: request.id,
      });
    }

    if (acceptsJwt && token) {
      try {
        const { data, error } = await supabase.auth.getUser(token);
        if (error || !data?.user) {
          log.warn({ request_id: request.id, reason: error?.message ?? "no user" }, "rejected supabase jwt");
          return reply.code(401).send({
            status: "unauthorized",
            code: "invalid_jwt",
            message: "The Supabase access token could not be verified.",
            request_id: request.id,
          });
        }
        request.auth = { method: "supabase_jwt", subject: data.user.id, email: data.user.email ?? null };
        return;
      } catch (err) {
        log.error({ request_id: request.id, err }, "supabase jwt verification failed");
        return reply.code(401).send({
          status: "unauthorized",
          code: "jwt_verification_unavailable",
          message: "Could not verify the access token.",
          request_id: request.id,
        });
      }
    }

    if (acceptsApiKey && !acceptsJwt) {
      return reply.code(401).send({
        status: "unauthorized",
        code: "api_key_required",
        message: `Provide the ${API_KEY_HEADER} header.`,
        request_id: request.id,
      });
    }
    return reply.code(401).send({
      status: "unauthorized",
      code: "credentials_required",
      message: `Provide either the ${API_KEY_HEADER} header or a verified Supabase access token.`,
      request_id: request.id,
    });
  }

  return authenticate;
}
