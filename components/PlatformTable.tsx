"use client";

import type { ReactNode } from "react";
import { Icon } from "@/components/IconButton";
import { useLocale } from "@/lib/i18n";

/**
 * Shared pieces of the platform admin's compact tables (users and groups):
 * a row's name opens a details row below it. Style the table with
 * `platform-table`; open rows and their details carry `platform-row-open`.
 */

/** The row's name as a disclosure button for its details row. */
export function DisclosureName({ open, controls, onToggle, children }: {
  open: boolean; controls: string; onToggle: () => void; children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className="flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-1 text-left font-semibold text-slate-900"
    >
      <span className={`shrink-0 text-slate-400 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}>
        <Icon name="chevronRight" className="size-4" />
      </span>
      <span className="truncate">{children}</span>
    </button>
  );
}

/** Class names for a summary row and its details row. */
export const summaryRowClass = (open: boolean) => `border-b border-slate-100 ${open ? "bg-slate-50 platform-row-open" : ""}`;
export const detailsRowClass = "border-b border-slate-200 bg-slate-50 platform-row-open";

/** A short day.month.year date for table cells; the exact time goes in the title. */
export function useShortDate() {
  const { locale } = useLocale();
  return (value: string) => new Intl.DateTimeFormat(locale === "fi" ? "fi-FI" : "en", { day: "numeric", month: "numeric", year: "2-digit" }).format(new Date(value));
}
