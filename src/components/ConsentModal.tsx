"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { readConsent, type ConsentState } from "@/lib/collector/consent";
import { useCollector } from "@/lib/collector/use-collector";
import { acceptConsent, declineConsent, initCollector } from "@/lib/collector/tracker";

const OPEN_EVENT = "consent:request-open";

/** Ask the modal to open (used by header / section controls). */
export function requestConsentForm(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

function stateLine(state: ConsentState, at: string | null): string {
  if (state === "accepted") return at ? `Accepted ${new Date(at).toLocaleString()}` : "Accepted";
  if (state === "declined") return at ? `Declined ${new Date(at).toLocaleString()}` : "Declined";
  return "No decision recorded yet";
}

/** Small live pill for the site header. */
export function ConsentPill() {
  const { consent } = useCollector();
  const tone =
    consent === "accepted" ? "border-stamp/50 text-stamp" : consent === "declined" ? "border-rule text-taupe" : "border-ink/30 text-ink-soft";
  return (
    <span className={`inline-flex items-center gap-2 border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.16em] ${tone}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${consent === "accepted" ? "bg-stamp" : consent === "declined" ? "bg-taupe" : "bg-ink/40"}`} />
      {consent === "accepted" ? "collecting" : consent === "declined" ? "not collecting" : "consent pending"}
    </span>
  );
}

export function ConsentModal() {
  const pathname = usePathname();
  const collector = useCollector();
  const [open, setOpen] = useState(false);
  const [stamping, setStamping] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (pathname.startsWith("/admin")) return;
    initCollector();

    const current = readConsent();
    const autoOpen = window.setTimeout(() => {
      if (readConsent().state === "pending") setOpen(true);
    }, 700);

    const onOpen = () => setOpen(true);
    const onConsentChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ state: string }>).detail;
      if (detail?.state && detail.state !== "pending") setOpen(false);
    };

    window.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener("consent:changed", onConsentChanged);
    return () => {
      window.clearTimeout(autoOpen);
      window.removeEventListener(OPEN_EVENT, onOpen);
      window.removeEventListener("consent:changed", onConsentChanged);
    };
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false); // dismiss = no decision recorded
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (pathname.startsWith("/admin") || !open) return null;

  const handleAccept = async () => {
    setStamping(true);
    try {
      await acceptConsent();
    } finally {
      window.setTimeout(() => {
        setStamping(false);
        setOpen(false);
      }, 1150);
    }
  };

  const handleDecline = () => {
    declineConsent();
    setOpen(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto bg-ink/70 px-4 py-6 backdrop-blur-[2px] sm:items-center">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="consent-title"
        tabIndex={-1}
        className="slip-in relative w-full max-w-xl bg-paper shadow-[0_40px_90px_rgba(10,16,28,0.45)] outline-none"
      >
        <div className="perforation absolute inset-x-0 top-0" aria-hidden="true" />

        <div className="flex items-center justify-between border-b border-dashed border-rule px-5 pt-5 pb-3 font-mono text-[10px] uppercase tracking-[0.18em] text-taupe sm:px-7">
          <span>Form AC-90</span>
          <span>Consent to collect · rev. 1.0</span>
        </div>

        <div className="px-5 pt-5 pb-6 sm:px-7">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-stamp">First-party data · past 90 days</p>
          <h2 id="consent-title" className="mt-2 font-display text-[clamp(1.9rem,5vw,2.6rem)] leading-[1.04] text-ink">
            May we keep the last ninety days?
          </h2>

          <p className="mt-4 text-[15px] leading-[1.65] text-ink-soft">
            Accepting allows this site to set cookies and to collect the past <strong className="text-ink">3 months (90 days)</strong> of
            your activity on this domain — pages, clicks, stored preferences and session history — so your personal AI agent can be trained
            on your own record. Nothing is sent until you accept.
          </p>

          <ul className="mt-5 border-y border-rule font-mono text-[12px] text-ink-soft">
            {[
              ["Cookies & storage", "localStorage, IndexedDB, non-HttpOnly cookies on this domain"],
              ["Interaction history", "timestamps of pages, clicks, forms and scroll depth"],
              ["Retention", "90 days, then deleted from the database"],
              ["Who can read it", "your server only — locked behind the service role"],
            ].map(([label, detail]) => (
              <li key={label} className="flex flex-col gap-0.5 border-b border-dashed border-rule px-0 py-2.5 last:border-0 sm:flex-row sm:gap-4">
                <span className="w-44 shrink-0 uppercase tracking-[0.1em] text-ink">{label}</span>
                <span className="min-w-0 flex-1 break-words">{detail}</span>
              </li>
            ))}
          </ul>

          <p className="mt-4 font-mono text-[11px] leading-relaxed text-taupe">
            {stateLine(collector.consent, collector.consentAt)}
            {collector.configured ? ` · sync → ${collector.endpoint}` : " · endpoint not configured, nothing will be sent"}
          </p>

          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={handleDecline}
              className="border border-ink/30 px-5 py-3 font-mono text-[12px] uppercase tracking-[0.16em] text-ink transition hover:border-ink hover:bg-ink hover:text-paper focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={() => void handleAccept()}
              className="border border-stamp bg-stamp px-5 py-3 font-mono text-[12px] uppercase tracking-[0.16em] text-paper transition hover:bg-[#a93724] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stamp"
            >
              Accept &amp; collect 90 days
            </button>
          </div>

          <p className="mt-4 text-[12px] leading-relaxed text-taupe">
            Declining stores the decision on this device only. No cookies are set for collection, no activity is recorded, and nothing is
            transmitted. You can change your mind at any time from the Consent section.
          </p>
        </div>

        {stamping && (
          <div className="pointer-events-none absolute right-4 bottom-6 sm:right-8" aria-hidden="true">
            <div className="stamp-mark border-[3px] border-stamp px-3 py-1.5 text-center text-stamp opacity-90">
              <span className="block font-mono text-[13px] font-semibold uppercase tracking-[0.14em]">Consent recorded</span>
              <span className="block font-mono text-[9px] uppercase tracking-[0.22em]">{new Date().toISOString().slice(0, 10)} · AC-90</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
