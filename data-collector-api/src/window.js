/**
 * Ingest-time hygiene for event timestamps: everything older than the
 * retention window (90 days) or further in the future than the allowed clock
 * skew is dropped rather than stored, so the training pipeline only ever sees
 * records inside its window.
 */

import crypto from "node:crypto";

export const DAY_MS = 86_400_000;

export function parseTimestamp(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return ms;
}

/**
 * @param {Array<{event_type:string,payload:object,occurred_at:string}>} events
 * @param {{windowDays:number,maxSkewMs:number,now?:number}} options
 * @returns {{accepted:Array,dropped:{out_of_window:number,invalid:number,future:number}}}
 */
export function filterEventsByWindow(events, { windowDays, maxSkewMs, now = Date.now() }) {
  const oldest = now - windowDays * DAY_MS;
  const newest = now + maxSkewMs;
  const accepted = [];
  const dropped = { out_of_window: 0, invalid: 0, future: 0 };

  for (const event of events) {
    const ms = parseTimestamp(event.occurred_at);
    if (ms === null) {
      dropped.invalid += 1;
      continue;
    }
    if (ms > newest) {
      dropped.future += 1;
      continue;
    }
    if (ms < oldest) {
      dropped.out_of_window += 1;
      continue;
    }
    accepted.push({
      event_type: event.event_type,
      payload: event.payload ?? {},
      occurred_at: new Date(ms).toISOString(),
    });
  }

  return { accepted, dropped };
}

export function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** sha256(pepper + ip) -> hex, so raw IPs are never persisted. */
export function hashIp(ip, pepper) {
  if (!ip || typeof ip !== "string") return null;
  return crypto.createHash("sha256").update(`${pepper ?? ""}${ip}`, "utf8").digest("hex");
}
