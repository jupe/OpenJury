"use client";

import { Icon, type IconName } from "@/components/IconButton";
import { useLocale } from "@/lib/i18n";

const labels: Record<string, string> = {
  draft: "Draft",
  submission: "Open for entries",
  voting: "Voting",
  review_pending: "In review",
  results_published: "Results published",
};

const styles: Record<string, string> = {
  draft: "bg-slate-100 text-slate-700",
  submission: "bg-emerald-100 text-emerald-800",
  voting: "bg-indigo-100 text-indigo-800",
  review_pending: "bg-amber-100 text-amber-800",
  results_published: "bg-golden text-charcoal",
};

// Each phase also has a symbol, so it can be told apart at a glance; the word stays beside it.
const icons: Record<string, IconName> = {
  draft: "edit",
  submission: "addImage",
  voting: "ballot",
  review_pending: "view",
  results_published: "trophy",
};

export function statusLabel(status: string) {
  return labels[status] ?? status;
}

/** The phase as a coloured pill; `compact` fits it beside a name in a list. */
export function StatusBadge({ status, compact = false }: { status: string; compact?: boolean }) {
  const { t } = useLocale();
  return (
    <span className={`status-badge inline-flex items-center gap-1 rounded-full text-xs font-semibold ${compact ? "shrink-0 whitespace-nowrap px-2 py-0.5" : "px-2.5 py-1"} ${styles[status] ?? styles.draft}`}>
      <Icon name={icons[status] ?? "edit"} className="size-3.5 shrink-0" />
      {t(statusLabel(status))}
    </span>
  );
}

const nextTransition: Record<string, { target: string; action: string; label: string; icon: IconName; hint: string; confirm: string; error: string }> = {
  draft: {
    target: "submission",
    action: "Open submissions",
    label: "Open submissions",
    icon: "play",
    hint: "Members can then submit entries, and the draft can no longer be edited.",
    error: "Unable to open submissions: {error}",
    confirm: "Open submissions? Members can then submit entries, and the draft can no longer be edited.",
  },
  submission: {
    target: "voting",
    action: "Close submissions and start voting",
    // The visible label is the end of the action, so the button's name still contains it.
    label: "Start voting",
    icon: "play",
    hint: "Entries are numbered for blind voting and can no longer be changed.",
    error: "Unable to close submissions and start voting: {error}",
    confirm: "Close submissions and start voting? Entries are numbered for blind voting and can no longer be changed.",
  },
  voting: {
    target: "review_pending",
    action: "Close voting",
    label: "Close voting",
    icon: "lock",
    hint: "Ballots can no longer be changed, and you can review results before publishing them.",
    error: "Unable to close voting: {error}",
    confirm: "Close voting? Ballots can no longer be changed, and you can review results before publishing them.",
  },
};

const previousTransition: Record<string, { target: string; action: string; confirm: string; error: string }> = {
  submission: {
    target: "draft",
    action: "Return to draft",
    error: "Unable to return competition to draft: {error}",
    confirm: "Return this competition to draft? Members will no longer be able to submit entries.",
  },
  voting: {
    target: "submission",
    action: "Reopen submissions",
    error: "Unable to reopen submissions: {error}",
    confirm: "Reopen submissions? This is only available before any votes have been cast. Deadlines that have passed are cleared, so set new ones in Settings.",
  },
  review_pending: {
    target: "voting",
    action: "Reopen voting",
    error: "Unable to reopen voting: {error}",
    confirm: "Reopen voting? Existing ballots will be retained, scheduled publication will be cancelled, and the voting deadline must still be in the future. You can move it in Settings.",
  },
  results_published: {
    target: "review_pending",
    action: "Return to review",
    error: "Unable to return competition to review: {error}",
    confirm: "Return to review? Published results will no longer be visible and their snapshots will be removed.",
  },
};

/**
 * The admin's next manual step in the lifecycle enforced by
 * transition_competition. Review is finished by publishing results instead.
 * A vote-only competition has no submissions, so its draft opens voting.
 */
export function nextTransitionOf(status: string, voteOnly: boolean): (typeof nextTransition)[string] | undefined {
  return voteOnly && status === "draft" ? {
    target: "voting",
    action: "Open voting",
    label: "Open voting",
    icon: "play",
    hint: "Group members can then vote, and the picture and options can no longer be changed.",
    error: "Unable to open voting: {error}",
    confirm: "Open voting? Group members can then vote, and the picture and options can no longer be changed.",
  } : nextTransition[status];
}

/** The admin's step back, where the lifecycle allows one. */
export function previousTransitionOf(status: string, voteOnly: boolean): (typeof previousTransition)[string] | undefined {
  return voteOnly && status === "voting" ? {
    target: "draft",
    action: "Return to draft",
    error: "Unable to return competition to draft: {error}",
    confirm: "Return this competition to draft? This is only available before anyone has voted, and if no emails were sent when voting opened.",
  } : previousTransition[status];
}
