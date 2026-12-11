import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const ADMIN_SESSION_COOKIE = "palimpsest_admin_session";
export const ADMIN_SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

function getAdminSecrets() {
  const password = process.env.ADMIN_PASSWORD?.trim();
  const signingSecret = process.env.ADMIN_SESSION_SECRET?.trim();
  if (!password || password.length < 16 || !signingSecret || signingSecret.length < 32) {
    return null;
  }
  return { password, signingSecret };
}

export function isAdminConfigured() {
  return getAdminSecrets() !== null;
}

export function verifyAdminPassword(candidate: unknown) {
  const secrets = getAdminSecrets();
  if (!secrets || typeof candidate !== "string" || candidate.length > 1024) return false;

  // Compare fixed-size digests to avoid leaking password length or timing.
  const expected = createHash("sha256").update(secrets.password).digest();
  const received = createHash("sha256").update(candidate).digest();
  return timingSafeEqual(expected, received);
}

function sign(expiresAt: string, signingSecret: string) {
  return createHmac("sha256", signingSecret).update(expiresAt).digest("base64url");
}

export function createAdminSession() {
  const secrets = getAdminSecrets();
  if (!secrets) throw new Error("Admin access is not configured");
  const expiresAt = String(Date.now() + ADMIN_SESSION_MAX_AGE_SECONDS * 1000);
  return `${expiresAt}.${sign(expiresAt, secrets.signingSecret)}`;
}

export function isValidAdminSession(token: string | undefined | null) {
  const secrets = getAdminSecrets();
  if (!secrets || !token) return false;

  const [expiresAt, signature, extra] = token.split(".");
  if (!expiresAt || !signature || extra !== undefined || !/^\d{13}$/.test(expiresAt)) return false;
  if (Number(expiresAt) <= Date.now()) return false;

  const expected = Buffer.from(sign(expiresAt, secrets.signingSecret));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
