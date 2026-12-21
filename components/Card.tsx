import type { ReactNode } from "react";

export default function Card({
  id,
  title,
  action,
  banner,
  headingLevel = 2,
  wrapAction = false,
  children,
}: {
  /** Optional anchor target; the card leaves room for the header when scrolled to. */
  id?: string;
  title: ReactNode;
  /** Optional control shown next to the title, such as an add button. */
  action?: ReactNode;
  /** Optional full-width strip above the title, such as a topic banner. */
  banner?: ReactNode;
  /** 1 when the card heads its page, such as a competition. */
  headingLevel?: 1 | 2;
  /** Let a wide action move below the title on narrow screens instead of squeezing it. */
  wrapAction?: boolean;
  /** Omit for a title-only card. */
  children?: ReactNode;
}) {
  const Heading = headingLevel === 1 ? "h1" : "h2";
  const heading = <Heading className="card-title text-xl font-semibold tracking-tight">{title}</Heading>;
  return (
    <section id={id} className={`app-card min-w-0 scroll-mt-24 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6 ${banner ? "overflow-hidden" : ""}`}>
      {banner && <div className="card-banner">{banner}</div>}
      {action ? (
        <div className={`flex items-center justify-between gap-3 ${wrapAction ? "flex-wrap gap-y-2" : ""}`}>{heading}{action}</div>
      ) : heading}
      {children != null && children !== false && <div className="space-y-4 text-slate-600">{children}</div>}
    </section>
  );
}
