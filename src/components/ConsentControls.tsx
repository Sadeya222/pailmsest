"use client";

import { useCollector } from "@/lib/collector/use-collector";
import { acceptConsent, declineConsent } from "@/lib/collector/tracker";
import { requestConsentForm } from "./ConsentModal";

/** Consent management block: read the current decision, change it, purge. */
export function ConsentControls() {
  const state = useCollector();

  const stateCopy =
    state.consent === "accepted"
      ? "Consent granted. Cookies are set, the 90-day record is gathered and batches sync to the API as you browse."
      : state.consent === "declined"
        ? "Consent declined. The decision is stored on this device only — no cookies for collection, no history, no requests."
        : "No decision recorded yet. The modal appears on first visit and nothing is collected until you choose.";

  return (
    <div className="border border-ink/15 bg-paper">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/15 px-4 py-3 sm:px-6">
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-taupe">Decision on this device</span>
        <span
          className={`font-mono text-[10px] uppercase tracking-[0.16em] ${
            state.consent === "accepted" ? "text-stamp" : state.consent === "declined" ? "text-taupe" : "text-ink-soft"
          }`}
        >
          {state.consent}
        </span>
      </div>

      <div className="px-4 py-5 sm:px-6">
        <p className="max-w-2xl text-[15px] leading-[1.65] text-ink-soft">{stateCopy}</p>

        <dl className="mt-5 grid gap-x-8 gap-y-2 font-mono text-[11px] sm:grid-cols-2">
          <div className="flex justify-between border-b border-dashed border-rule py-1.5">
            <dt className="uppercase tracking-[0.14em] text-taupe">Decided</dt>
            <dd className="text-ink">{state.consentAt ? new Date(state.consentAt).toLocaleString() : "—"}</dd>
          </div>
          <div className="flex justify-between border-b border-dashed border-rule py-1.5">
            <dt className="uppercase tracking-[0.14em] text-taupe">Storage</dt>
            <dd className="text-ink">localStorage + SameSite=Lax cookie</dd>
          </div>
          <div className="flex justify-between border-b border-dashed border-rule py-1.5">
            <dt className="uppercase tracking-[0.14em] text-taupe">Queued</dt>
            <dd className="text-ink">{state.queueSize} events</dd>
          </div>
          <div className="flex justify-between border-b border-dashed border-rule py-1.5">
            <dt className="uppercase tracking-[0.14em] text-taupe">Endpoint</dt>
            <dd className="max-w-[60%] truncate text-ink">{state.configured ? state.endpoint : "not configured"}</dd>
          </div>
        </dl>

        <div className="mt-6 flex flex-wrap gap-3">
          {state.consent !== "accepted" && (
            <button
              type="button"
              onClick={() => void acceptConsent()}
              className="border border-stamp bg-stamp px-5 py-3 font-mono text-[12px] uppercase tracking-[0.16em] text-paper transition hover:bg-[#a93724] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stamp"
            >
              Accept &amp; collect 90 days
            </button>
          )}
          {state.consent === "accepted" && (
            <button
              type="button"
              onClick={() => declineConsent()}
              className="border border-ink/30 px-5 py-3 font-mono text-[12px] uppercase tracking-[0.16em] text-ink transition hover:border-stamp hover:text-stamp focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stamp"
            >
              Withdraw consent &amp; purge local data
            </button>
          )}
          {state.consent !== "declined" && (
            <button
              type="button"
              onClick={() => declineConsent()}
              className="border border-ink/30 px-5 py-3 font-mono text-[12px] uppercase tracking-[0.16em] text-ink transition hover:border-ink hover:bg-ink hover:text-paper focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
            >
              Decline
            </button>
          )}
          <button
            type="button"
            onClick={requestConsentForm}
            className="border border-transparent px-5 py-3 font-mono text-[12px] uppercase tracking-[0.16em] text-taupe transition hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            Read the full form
          </button>
        </div>
      </div>
    </div>
  );
}
