"use client";

import { Icon } from "@/components/IconButton";
import { useLocale, type Locale } from "@/lib/i18n";

const AUTOMATIC = "auto";

/**
 * The visitor's language choice: automatic (the group's language, else
 * Finnish), or Finnish or English saved explicitly. It shows the saved choice,
 * not the language on screen, so either language can be saved explicitly.
 * Language names are written in their own language.
 */
export default function LanguageSelect({ compact = false }: {
  /** A small globe-and-code control for the header, for signed-out visitors. */
  compact?: boolean;
}) {
  const { locale, choice, setLocale, t } = useLocale();
  const select = (
    <select
      aria-label={t("Language")}
      value={choice ?? AUTOMATIC}
      onChange={(event) => setLocale(event.target.value === AUTOMATIC ? null : event.target.value as Locale)}
      className={compact
        // Invisible over the compact label, so the native picker opens on tap.
        ? "absolute inset-0 size-full cursor-pointer text-base opacity-0"
        : "min-h-11 w-auto max-w-44 cursor-pointer rounded-lg border-slate-200 py-1 pr-7 pl-2 font-normal"}
    >
      <option value={AUTOMATIC}>{t("Automatic (group language)")}</option>
      <option value="fi" lang="fi">Suomi</option>
      <option value="en" lang="en">English</option>
    </select>
  );
  if (!compact) return select;
  return (
    <span className="relative flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full px-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2">
      <Icon name="globe" className="size-5 text-slate-500" />
      <span aria-hidden className="uppercase">{locale}</span>
      {select}
    </span>
  );
}
