import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ConsentModal } from "@/components/ConsentModal";
import { CollectorStrip } from "@/components/CollectorConsole";
import "./globals.css";

export const metadata: Metadata = {
  title: "Palimpsest — ninety days of you, kept in your own hand",
  description:
    "First-party consent form and 90-day activity collector. Nothing is read from this origin until you accept, and nothing older than 90 days is ever stored.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* App Router has no _document: the layout head is the correct place for
            a stylesheet link. next/font would need a build-time download. */}
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&family=Instrument+Serif:ital@0;1&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="bg-paper text-ink antialiased">
        {children}
        <ConsentModal />
        <CollectorStrip />
      </body>
    </html>
  );
}
