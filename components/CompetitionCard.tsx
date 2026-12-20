"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { StatusBadge } from "@/components/CompetitionStatus";
import type { CompetitionRoleName } from "@/components/Membership";
import { useLocale } from "@/lib/i18n";

/** What a competition card needs; the group page, Home and the Competitions page each load more. */
export type CardCompetition = {
  id: string;
  name: string;
  status: string;
  submission_deadline: string | null;
  voting_deadline: string | null;
  // Row-level security returns only the signed-in user's own role row.
  competition_participants?: { role: CompetitionRoleName }[] | null;
};

/** What the signed-in user still has to do in an open competition (get_my_competition_actions). */
export type CompetitionAction = "join" | "submit" | "vote";

export const actionLabels: Record<CompetitionAction, string> = {
  join: "Choose your role",
  submit: "Submit your entry",
  vote: "Vote now",
};

/**
 * The user's next step in a competition, if it is still possible at `now`.
 * get_my_competition_actions answers for the moment it ran; a deadline may
 * pass while the page stays open. Mirrors the RPC: joining stays open for
 * the whole submission phase, submitting ends at the submission deadline,
 * and joining or voting during voting ends at the voting deadline.
 */
export function pendingAction(
  competition: Pick<CardCompetition, "id" | "status" | "submission_deadline" | "voting_deadline">,
  actions: ReadonlyMap<string, CompetitionAction>,
  now: number,
): CompetitionAction | undefined {
  const action = actions.get(competition.id);
  if (!action) return undefined;
  const before = (deadline: string | null) => !deadline || now < Date.parse(deadline);
  if (competition.status === "submission") return action === "join" || before(competition.submission_deadline) ? action : undefined;
  if (competition.status === "voting") return before(competition.voting_deadline) ? action : undefined;
  return undefined;
}

/** The current time, updated every minute, for "closes in 20 minutes" texts. */
export function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

const roleBadges: Record<CompetitionRoleName, { tip: string; className: string; icon: string }> = {
  participant: {
    tip: "You are a participant: you submit an entry",
    className: "border-indigo-200 bg-indigo-50 text-indigo-700",
    icon: "M4 20h4L18.5 9.5a2.1 2.1 0 0 0-4-4L4 16v4ZM13.5 6.5l4 4",
  },
  audience: {
    tip: "You are in the audience: you score the entries",
    className: "border-amber-200 bg-amber-50 text-amber-700",
    icon: "m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8L12 3Z",
  },
};

/** The signed-in user's own role in a competition, as an icon with a tooltip shown on hover, tap or focus. */
function RoleBadge({ role }: { role: CompetitionRoleName }) {
  const { t } = useLocale();
  const badge = roleBadges[role];
  return (
    // The tooltip positions against the surrounding badge row, so it stays inside the card.
    <span className="group inline-flex">
      <span
        role="img"
        tabIndex={0}
        aria-label={t(badge.tip)}
        className={`flex h-7 w-7 cursor-help items-center justify-center rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${badge.className}`}
      >
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
          <path d={badge.icon} />
        </svg>
      </span>
      <span
        aria-hidden
        className="pointer-events-none absolute top-full right-0 z-20 mt-1.5 w-max max-w-56 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
      >
        {t(badge.tip)}
      </span>
    </span>
  );
}

export type Progress = {
  competition_id: string;
  joined_count: number;
  participant_count: number;
  submitted_count: number;
  complete_ballot_count: number;
  eligible_voter_count: number;
};

const HOUR = 3_600_000;
/** A phase's deadline is shown on the card only when it is this close. */
const DEADLINE_SOON = 48 * HOUR;

/** The deadline of the phase the competition is in, if it has one. */
function phaseDeadline(competition: CardCompetition) {
  if (competition.status === "submission") return competition.submission_deadline;
  if (competition.status === "voting") return competition.voting_deadline;
  return null;
}

/** "in 5 hours", "in 20 minutes", localized, for a time within DEADLINE_SOON. */
function relativeTime(locale: string, until: number) {
  const format = new Intl.RelativeTimeFormat(locale === "fi" ? "fi-FI" : "en", { numeric: "auto" });
  return until >= HOUR ? format.format(Math.round(until / HOUR), "hour") : format.format(Math.max(1, Math.round(until / 60_000)), "minute");
}

/** A count against its target, as text and a bar. */
function ProgressMeter({ label, done, total }: { label: string; done: number; total: number }) {
  return (
    <span className="flex min-w-0 flex-[1_1_9rem] flex-col gap-1">
      <span className="tabular-nums">{label}</span>
      <progress aria-label={label} value={done} max={Math.max(total, 1)} className="h-1.5 w-full accent-emerald-600" />
    </span>
  );
}

/**
 * How the competition is going in its current phase: who has joined and
 * submitted while entries are open, who has voted after that. The deadline
 * appears only when it is near or has passed while the phase is still open.
 */
function CompetitionSummary({ competition, progress, now }: { competition: CardCompetition; progress?: Progress; now: number }) {
  const { t, locale, formatDateTime } = useLocale();
  const deadline = phaseDeadline(competition);
  const until = deadline ? Date.parse(deadline) - now : Infinity;
  const entries = (count: number) => t(count === 1 ? "1 entry" : "{count} entries", { count });
  let stats: ReactNode = null;
  if (progress && competition.status === "submission") {
    stats = (
      <>
        <span className="tabular-nums">{t("{count} joined", { count: progress.joined_count })}</span>
        {progress.participant_count > 0 && (
          <ProgressMeter
            label={t("{done} of {total} submitted", { done: progress.submitted_count, total: progress.participant_count })}
            done={progress.submitted_count}
            total={progress.participant_count}
          />
        )}
      </>
    );
  } else if (progress && (competition.status === "voting" || competition.status === "review_pending")) {
    stats = (
      <>
        <span className="tabular-nums">{entries(progress.submitted_count)}</span>
        {progress.eligible_voter_count > 0 && (
          <ProgressMeter
            label={t("{done} of {total} voted", { done: progress.complete_ballot_count, total: progress.eligible_voter_count })}
            done={progress.complete_ballot_count}
            total={progress.eligible_voter_count}
          />
        )}
      </>
    );
  } else if (progress && competition.status === "results_published") {
    stats = (
      <span className="tabular-nums">
        {entries(progress.submitted_count)} · {t("{count} voted", { count: progress.complete_ballot_count })}
      </span>
    );
  }
  const closing = deadline && until <= DEADLINE_SOON && (
    <p className="text-sm font-semibold text-amber-800">
      <time dateTime={deadline} title={formatDateTime(deadline)}>
        {until <= 0
          ? t(competition.status === "submission" ? "Submission deadline passed" : "Voting deadline passed")
          : t(competition.status === "submission" ? "Submissions close {when}" : "Voting closes {when}", { when: relativeTime(locale, until) })}
      </time>
    </p>
  );
  if (!stats && !closing) return null;
  return (
    <div className="min-w-0 flex-1 space-y-1">
      {stats && <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">{stats}</p>}
      {closing}
    </div>
  );
}

/**
 * One competition: its name, the user's role, status, and how the current
 * phase is going. `group` names the competition's group where the list mixes
 * groups; `action` adds the user's next step; children hold admin controls.
 */
export function CompetitionCard({ competition, progress, now, group, action, children }: {
  competition: CardCompetition;
  progress?: Progress;
  now: number;
  group?: { id: string; name: string } | null;
  action?: CompetitionAction;
  children?: ReactNode;
}) {
  const { t } = useLocale();
  const href = `/competition/${encodeURIComponent(competition.id)}`;
  const role = competition.competition_participants?.[0]?.role;
  return (
    <li className={`space-y-2 rounded border p-4 ${action ? "border-indigo-200 bg-indigo-50" : "border-slate-200"}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-3">
        <div className="min-w-0 flex-[1_1_10rem]">
          <Link className="inline-flex min-h-11 items-center font-semibold break-words underline" href={href}>
            {competition.name}
          </Link>
          {group && (
            <Link href={`/group/${encodeURIComponent(group.id)}`} className="block text-sm break-words text-slate-500 hover:underline">
              {group.name}
            </Link>
          )}
        </div>
        <p className="relative ml-auto flex min-h-11 shrink-0 items-center gap-2 text-sm text-slate-600">
          {role && <RoleBadge role={role} />}
          <StatusBadge status={competition.status} />
        </p>
      </div>
      <div className="flex flex-wrap items-end justify-end gap-x-3 gap-y-2">
        <CompetitionSummary competition={competition} progress={progress} now={now} />
        {action && (
          <Link
            href={href}
            aria-label={`${t(actionLabels[action])}: ${competition.name}`}
            className="inline-flex min-h-11 shrink-0 items-center rounded-xl bg-indigo-600 px-3 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            {t(actionLabels[action])}
          </Link>
        )}
        {children}
      </div>
    </li>
  );
}
