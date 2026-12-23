"use client";

import Link from "next/link";
import { useEffect, useSyncExternalStore } from "react";
import Breadcrumbs from "@/components/Breadcrumbs";
import { ButtonLink } from "@/components/Button";
import { Icon } from "@/components/IconButton";
import LanguageSelect from "@/components/LanguageSelect";
import { useLocale } from "@/lib/i18n";
import { hasUnreadUpdates, updateNotes } from "@/lib/whats-new";

const storageKey = "openjury:whats-new-seen";
const changedEvent = "openjury:whats-new-read";
let sessionSeen: string[] = [];
let storageUnavailable = false;

function readSeen(): string[] {
  if (storageUnavailable) return sessionSeen;
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(stored) && stored.every((id) => typeof id === "string") ? stored : sessionSeen;
  } catch {
    // The unread indicator still works for this session with storage disabled.
    return sessionSeen;
  }
}

function subscribe(listener: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) listener();
  };
  window.addEventListener("storage", storage);
  window.addEventListener(changedEvent, listener);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(changedEvent, listener);
  };
}

/** Whether this device has updates its user has not opened yet. */
export function useUnreadUpdates() {
  return useSyncExternalStore(subscribe, () => hasUnreadUpdates(readSeen()), () => false);
}

/** The visitors' header link; signed-in users find the page in the account menu. */
export function WhatsNewLink() {
  const { t } = useLocale();
  const unread = useUnreadUpdates();
  return (
    <Link href="/whats-new" aria-label={t(unread ? "What's new — unread updates" : "What's new")}
      title={t("What's new")}
      className="relative flex min-h-11 min-w-11 items-center justify-center rounded-xl px-2 text-sm font-semibold hover:bg-slate-100">
      <Icon name="text" className="size-5 lg:hidden" />
      <span className="hidden lg:inline">{t("What's new")}</span>
      {unread && <span aria-hidden className="absolute top-1 right-0 size-2 rounded-full bg-indigo-600" />}
    </Link>
  );
}

export default function WhatsNew() {
  const { locale, t } = useLocale();
  useEffect(() => {
    sessionSeen = [...new Set([...readSeen(), ...updateNotes.map((note) => note.id)])];
    try {
      localStorage.setItem(storageKey, JSON.stringify(sessionSeen));
    } catch {
      // Keep the read state in memory when storage is unavailable.
      storageUnavailable = true;
    }
    window.dispatchEvent(new Event(changedEvent));
  }, []);

  return (
    <section className="space-y-5">
      <Breadcrumbs items={[{ label: t("Home"), href: "/" }, { label: t("What's new") }]} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-bold">{t("What's new")}</h1>
        <label className="flex items-center gap-2 text-sm font-semibold">
          {t("Language")} <LanguageSelect />
        </label>
      </div>
      <p className="text-slate-600">{t("Noteworthy improvements and fixes. Not every deployment needs an announcement.")}</p>
      {updateNotes.map((note) => (
        <article key={note.id} id={note.id} className="app-card space-y-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
          <time dateTime={note.date} className="text-sm text-slate-500">
            {new Intl.DateTimeFormat(locale === "fi" ? "fi-FI" : "en-GB", { dateStyle: "long", timeZone: "UTC" })
              .format(new Date(note.date))}
          </time>
          <h2 className="text-xl font-semibold">{note[locale].title}</h2>
          <p className="whitespace-pre-line">{note[locale].body}</p>
        </article>
      ))}
      {updateNotes.length === 0 && <p>{t("No updates yet.")}</p>}
      <ButtonLink href="/">{t("Back to home")}</ButtonLink>
    </section>
  );
}
