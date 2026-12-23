"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import AboutDialog from "@/components/AboutDialog";
import IconButton, { Icon } from "@/components/IconButton";
import LanguageSelect from "@/components/LanguageSelect";
import { useUnreadUpdates } from "@/components/WhatsNew";
import { useLocale } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";

/** Header account control: who is signed in, their profile, language, theme, what's new, about, and sign-out. */
export default function AccountMenu({ displayName, email, signingOut, onSignOut }: {
  displayName: string;
  email: string;
  signingOut: boolean;
  onSignOut: () => void;
}) {
  const { t } = useLocale();
  const { theme, setTheme } = useTheme();
  const unread = useUnreadUpdates();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const aboutDialog = useRef<HTMLDialogElement>(null);
  const panelId = useId();
  const initial = (displayName || email).charAt(0).toUpperCase() || "?";

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-label={`${t("Account")} (${email})${unread ? ` — ${t("unread updates")}` : ""}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-12 cursor-pointer items-center gap-2 rounded-full py-1 pr-3 pl-1 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 max-[479px]:pr-1"
      >
        <span aria-hidden className="relative flex h-9 w-9 items-center justify-center rounded-full bg-indigo-100 font-semibold text-indigo-700">
          {initial}
          {unread && <span className="absolute top-0 right-0 size-2.5 rounded-full border-2 border-white bg-indigo-600" />}
        </span>
        <span aria-hidden className="hidden text-sm font-semibold lg:inline">{t("Account")}</span>
        <svg aria-hidden viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`h-4 w-4 shrink-0 text-slate-500 transition-transform max-[479px]:hidden ${open ? "rotate-180" : ""}`}>
          <path d="m5 8 5 5 5-5" />
        </svg>
      </button>
      {open && (
        <div id={panelId} className="account-panel absolute top-full right-0 z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
          <div className="flex items-center gap-3 px-2 py-2">
            <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-indigo-100 font-semibold text-indigo-700">
              {initial}
            </span>
            <p className="min-w-0 flex-1 text-sm">
              <span className="sr-only">{t("Signed in as")} </span>
              {displayName && <span className="block truncate font-semibold text-slate-900">{displayName}</span>}
              <span className={`block truncate ${displayName ? "text-slate-500" : "font-semibold text-slate-900"}`} title={email}>{email}</span>
            </p>
            <IconButton icon="signOut" tone="danger" disabled={signingOut} aria-label={t(signingOut ? "Signing out…" : "Sign out")} onClick={onSignOut} />
          </div>
          <div className="mt-1 border-t border-slate-100 pt-1">
            <Link
              href="/profile"
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-slate-800 hover:bg-slate-100"
            >
              <Icon name="member" className="size-5 text-slate-500" />
              <span className="flex-1">{t("Profile")}</span>
              <Icon name="chevronRight" className="size-4 text-slate-400" />
            </Link>
            <label className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-slate-800">
              <Icon name="globe" className="size-5 text-slate-500" />
              <span className="flex-1">{t("Language")}</span>
              <LanguageSelect />
            </label>
            <label className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-slate-800">
              <span className="flex-1">{t("Theme")}</span>
              <select
                aria-label={t("Theme")}
                value={theme}
                onChange={(event) => setTheme(event.target.value as Theme)}
                className="min-h-11 w-auto cursor-pointer rounded-lg border-slate-200 py-1 pr-7 pl-2 font-normal"
              >
                <option value="white">{t("White")}</option>
                <option value="dark">{t("Dark")}</option>
                <option value="auto">{t("Auto")}</option>
              </select>
            </label>
          </div>
          <div className="mt-1 border-t border-slate-100 pt-1">
            <Link
              href="/whats-new"
              aria-label={t(unread ? "What's new — unread updates" : "What's new")}
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-slate-800 hover:bg-slate-100"
            >
              <Icon name="text" className="size-5 text-slate-500" />
              <span className="flex-1">{t("What's new")}</span>
              {unread && <span aria-hidden className="size-2 rounded-full bg-indigo-600" />}
              <Icon name="chevronRight" className="size-4 text-slate-400" />
            </Link>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                // This item goes away with the menu: closing the dialog returns focus to the trigger.
                trigger.current?.focus();
                aboutDialog.current?.showModal();
              }}
              className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold text-slate-800 hover:bg-slate-100"
            >
              <Icon name="info" className="size-5 text-slate-500" />
              <span className="flex-1">{t("About OpenJury")}</span>
            </button>
          </div>
        </div>
      )}
      <AboutDialog ref={aboutDialog} />
    </div>
  );
}
