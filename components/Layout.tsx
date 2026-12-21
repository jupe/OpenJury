"use client";

import Link from "next/link";
import { useId, useRef, type ReactNode } from "react";
import { ConnectionBanner, ConnectionDot } from "@/components/ConnectionStatus";
import IconButton from "@/components/IconButton";
import MobileNavigation, { DesktopSections } from "@/components/MobileNavigation";
import Rosette from "@/components/Rosette";
import { WhatsNewLink } from "@/components/WhatsNew";
import { LocalizedText, useLocale } from "@/lib/i18n";

export default function Layout({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  const aboutDialog = useRef<HTMLDialogElement>(null);
  const aboutTitle = useId();
  return (
    <div className="min-h-dvh">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:rounded-xl focus:bg-white focus:p-4">
        <LocalizedText message="Skip to content" />
      </a>
      <header className="site-header border-b border-slate-200">
        <nav aria-label={t("Main navigation")} className="site-nav mx-auto flex max-w-5xl items-center justify-between gap-3 max-[479px]:gap-1">
          <Link href="/" className="flex min-h-12 items-center gap-2 text-xl font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4">
            <Rosette className="brand-mark">OJ</Rosette>
            <span className="brand-name max-[479px]:sr-only">OpenJury</span>
          </Link>
          <DesktopSections />
          <div className="flex items-center gap-2 max-[479px]:gap-0">
            <WhatsNewLink />
            <ConnectionDot />
            <IconButton icon="info" aria-label={t("About OpenJury")} onClick={() => aboutDialog.current?.showModal()} />
            <dialog ref={aboutDialog} aria-labelledby={aboutTitle}
              className="app-dialog m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl p-5 shadow-xl">
              <div className="flex items-center justify-between gap-3">
                <h2 id={aboutTitle} className="text-lg font-semibold">{t("About OpenJury")}</h2>
                <IconButton icon="cancel" aria-label={t("Close")} onClick={() => aboutDialog.current?.close()} />
              </div>
              <p className="mt-2 text-slate-600">{t("Competitions and blind voting for communities.")}</p>
              <a href="https://github.com/jupe/OpenJury"
                className="mt-4 inline-flex min-h-11 items-center font-semibold text-indigo-700 underline underline-offset-4">
                {t("View project on GitHub")} <span aria-hidden="true" className="ml-1">↗</span>
              </a>
            </dialog>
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
