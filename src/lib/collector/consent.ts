/**
 * Consent state: persisted in `localStorage` (authoritative in-browser) and in
 * a first-party cookie so the server can recognise the decision on a later
 * request without any JS. Decline is persisted exactly like accept.
 */
import {
  CONSENT_COOKIE_NAME,
  CONSENT_STORAGE_KEY,
  CONSENT_VERSION,
} from "./config";

export type ConsentState = "accepted" | "declined" | "pending";

export interface ConsentRecord {
  state: ConsentState;
  decidedAt: string | null;
  version: number;
}

const PENDING: ConsentRecord = { state: "pending", decidedAt: null, version: CONSENT_VERSION };

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

function secureFlag(): string {
  if (!hasWindow()) return "";
  const { hostname, protocol } = window.location;
  const isLocal = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  // `Secure` is required by spec; browsers only accept it over TLS or on
  // localhost, so plain-HTTP LAN previews would silently drop the cookie.
  return protocol === "https:" || isLocal ? "; Secure" : "";
}

export function readConsent(): ConsentRecord {
  if (!hasWindow()) return PENDING;

  try {
    const stored = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Partial<ConsentRecord>;
      if (parsed.state === "accepted" || parsed.state === "declined") {
        return {
          state: parsed.state,
          decidedAt: typeof parsed.decidedAt === "string" ? parsed.decidedAt : null,
          version: typeof parsed.version === "number" ? parsed.version : CONSENT_VERSION,
        };
      }
    }
  } catch {
    // Corrupt or unavailable storage falls through to the cookie.
  }

  const fromCookie = readConsentCookie();
  if (fromCookie) return fromCookie;

  return PENDING;
}

export function readConsentCookie(): ConsentRecord | null {
  if (!hasWindow()) return null;
  const match = document.cookie
    .split("; ")
    .find((part) => part.startsWith(`${CONSENT_COOKIE_NAME}=`));
  if (!match) return null;

  const value = decodeURIComponent(match.slice(CONSENT_COOKIE_NAME.length + 1));
  const [state, decidedAt] = value.split("|");
  if (state !== "accepted" && state !== "declined") return null;
  return {
    state,
    decidedAt: decidedAt && Number.isFinite(Date.parse(decidedAt)) ? decidedAt : null,
    version: CONSENT_VERSION,
  };
}

export function persistConsent(state: Exclude<ConsentState, "pending">): ConsentRecord {
  const record: ConsentRecord = { state, decidedAt: new Date().toISOString(), version: CONSENT_VERSION };

  if (!hasWindow()) return record;

  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(record));
  } catch (err) {
    console.warn("[collector] could not persist consent to localStorage", err);
  }

  const maxAge = 60 * 60 * 24 * 365;
  const cookie = `${CONSENT_COOKIE_NAME}=${encodeURIComponent(`${state}|${record.decidedAt}`)}; Max-Age=${maxAge}; Path=/; SameSite=Lax${secureFlag()}`;
  try {
    document.cookie = cookie;
  } catch (err) {
    console.warn("[collector] could not persist consent cookie", err);
  }

  window.dispatchEvent(new CustomEvent("consent:changed", { detail: record }));
  return record;
}

export function clearConsent(): void {
  if (!hasWindow()) return;
  try {
    window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  const maxAge = 0;
  document.cookie = `${CONSENT_COOKIE_NAME}=; Max-Age=${maxAge}; Path=/; SameSite=Lax${secureFlag()}`;
  window.dispatchEvent(new CustomEvent("consent:changed", { detail: PENDING }));
}
