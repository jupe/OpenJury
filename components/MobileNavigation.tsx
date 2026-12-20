"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLocale } from "@/lib/i18n";
import { sections } from "@/lib/navigation";

function SectionIcon({ paths }: { paths: string[] }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

/** The phone tab bar: every main section, Profile included. */
export default function MobileNavigation() {
  const pathname = usePathname();
  const { t } = useLocale();
  return (
    <nav aria-label={t("Mobile navigation")} className="mobile-tabbar">
      {sections.map((section) => {
        const active = section.matches(pathname);
        return (
          <Link key={section.href} href={section.href} aria-current={active ? "page" : undefined}
            className={active ? "mobile-tab mobile-tab-active" : "mobile-tab"}>
            <SectionIcon paths={section.icon} />
            <span>{t(section.label)}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** The same sections as header links on wider screens, where the tab bar is hidden. */
export function DesktopSections() {
  const pathname = usePathname();
  const { t } = useLocale();
  return (
    <ul className="desktop-sections">
      {sections.filter((section) => !section.phoneOnly).map((section) => {
        const active = section.matches(pathname);
        return (
          <li key={section.href}>
            <Link href={section.href} aria-current={active ? "page" : undefined}
              className={`flex min-h-12 items-center rounded-xl px-3 text-sm font-semibold hover:bg-slate-100 ${active ? "text-indigo-700 underline decoration-2 underline-offset-8" : "text-slate-700"}`}>
              {t(section.label)}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
