import Link from "next/link";
import { useLocale } from "@/lib/i18n";

export type Crumb = { label: string; href?: string };

/**
 * Where the current page sits: Groups › Group › Competition › Manage.
 * `headedCurrent`: the page's h1 already names the current page, so phones
 * leave it out of view (screen readers still hear it) to save a line.
 */
export default function Breadcrumbs({ items, headedCurrent = false }: { items: Crumb[]; headedCurrent?: boolean }) {
  const { t } = useLocale();
  return (
    <nav aria-label={t("Breadcrumb")}>
      <ol className="flex flex-wrap items-center gap-x-1 text-sm text-slate-600">
        {items.map((item, index) => (
          <li key={index} className={`flex min-w-0 items-center gap-x-1 ${headedCurrent && !item.href ? "max-sm:sr-only" : ""}`}>
            {index > 0 && <span aria-hidden="true">›</span>}
            {item.href ? (
              <Link href={item.href} className="flex min-h-11 min-w-0 items-center break-words px-1 underline hover:text-indigo-700">
                {item.label}
              </Link>
            ) : (
              <span aria-current="page" className="min-w-0 break-words px-1 font-semibold text-slate-900">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
