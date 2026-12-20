import type { ReactNode } from "react";
import { icons, type Icon } from "@/components/TopicBanner";
import type { Topic } from "@/lib/topics";

/**
 * An empty list or screen: a small line drawing on a topic tint next to the
 * message, so "nothing here" reads as a state rather than a missing section.
 * The drawing is decorative; the message carries the meaning.
 */
export default function EmptyState({ icon, tint, children }: { icon: Icon; tint: Topic; children: ReactNode }) {
  return (
    <div className="empty-state flex items-center gap-4">
      <span aria-hidden="true" className="empty-state-art" style={{ background: `var(--t-${tint}-bg)`, color: `var(--t-${tint})` }}>
        <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          {icons[icon]}
        </svg>
      </span>
      <div className="min-w-0 flex-1 space-y-2">{children}</div>
    </div>
  );
}
