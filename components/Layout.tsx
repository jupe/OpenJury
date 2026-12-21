"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ConnectionBanner, ConnectionDot } from "@/components/ConnectionStatus";
import MobileNavigation, { DesktopSections } from "@/components/MobileNavigation";
import Rosette from "@/components/Rosette";
import { WhatsNewLink } from "@/components/WhatsNew";
import { LocalizedText, useLocale } from "@/lib/i18n";

export default function Layout({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  return (
    <div className="min-h-dvh">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:rounded-xl focus:bg-white focus:p-4">
        <LocalizedText message="Skip to content" />
      </a>
      <header className="site-header border-b border-slate-200">
        <nav aria-label={t("Main navigation")} className="site-nav mx-auto flex max-w-5xl items-center justify-between gap-3">
          <Link href="/" className="flex min-h-12 items-center gap-2 text-xl font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4">
            <Rosette className="brand-mark">OJ</Rosette>
            <span className="brand-name">OpenJury</span>
          </Link>
          <DesktopSections />
          <div className="flex items-center gap-2">
            <WhatsNewLink />
            <ConnectionDot />
            {/* Filled with the account menu by AuthBoundary once signed in. */}
            <div id="account-menu-slot" className="flex items-center" />
          </div>
        </nav>
        <ConnectionBanner />
      </header>
      <main id="main-content" tabIndex={-1} className="site-main mx-auto max-w-5xl space-y-5">{children}</main>
      <MobileNavigation />
    </div>
  );
}
