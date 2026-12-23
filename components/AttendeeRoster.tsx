"use client";

import { Icon, type IconName } from "@/components/IconButton";
import { groupRoster, type AttendeeStep, type RosterAttendee, type RosterGroup, type StepState } from "@/lib/attendee-status";
import { useLocale } from "@/lib/i18n";

const groups: Record<RosterGroup, { label: string; icon: IconName; style: string }> = {
  participant: { label: "Participants", icon: "participant", style: "bg-indigo-50 text-indigo-700" },
  audience: { label: "Audience", icon: "audience", style: "bg-amber-50 text-amber-700" },
  none: { label: "Not taking part", icon: "member", style: "bg-slate-100 text-slate-600" },
};

// Shape as well as colour tells the states apart: a tick, a clock or a dash.
const states: Record<StepState, { icon: IconName; style: string }> = {
  done: { icon: "save", style: "bg-emerald-100 text-emerald-800" },
  waiting: { icon: "clock", style: "bg-amber-100 text-amber-800" },
  missed: { icon: "none", style: "bg-slate-100 text-slate-600" },
};

const stepLabels: Record<AttendeeStep["step"], Record<StepState, string>> = {
  entry: { done: "Submitted", waiting: "Entry not submitted yet", missed: "No submission" },
  vote: { done: "Has voted", waiting: "Has not voted yet", missed: "Has not voted" },
};

const legendOrder = (["entry", "vote"] as const).flatMap((step) =>
  (["done", "waiting", "missed"] as const).map((state) => ({ step, state })));

/** What it is about beside how it stands, such as an entry with a tick. Decorative: name it where it is used. */
function StepMark({ step, state, textEntries }: AttendeeStep & { textEntries: boolean }) {
  return (
    <span aria-hidden className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 ${states[state].style}`}>
      <Icon name={step === "vote" ? "vote" : textEntries ? "text" : "images"} className="size-4" />
      <Icon name={states[state].icon} className="size-3.5" />
    </span>
  );
}

/**
 * Everyone in the competition by how they take part, with a symbol for each
 * step they have done or are awaited for. The key above names every symbol in
 * use, and opening a person spells theirs out, so nothing depends on hovering.
 */
export default function AttendeeRoster({ attendees, status, participantsVote, textEntries }: {
  attendees: RosterAttendee[];
  status: string;
  participantsVote: boolean;
  textEntries: boolean;
}) {
  const { t, locale } = useLocale();
  const roster = groupRoster(attendees, status, participantsVote, locale);
  const allSteps = roster.flatMap(({ rows }) => rows.flatMap(({ steps }) => steps));
  const legend = legendOrder
    .map((item) => ({ ...item, count: allSteps.filter(({ step, state }) => step === item.step && state === item.state).length }))
    .filter(({ count }) => count > 0);
  const hasAdmin = attendees.some(({ role }) => role === "admin");
  const roleLabel = (role: string) => t(role === "admin" ? "Admin" : role === "member" ? "Member" : "Former member");

  return (
    <>
      {(legend.length > 0 || hasAdmin) && (
        <dl aria-label={t("Symbols")} className="flex flex-wrap gap-x-4 gap-y-2 rounded-xl bg-slate-50 p-3 text-sm">
          {legend.map(({ step, state, count }) => (
            <div key={`${step}:${state}`} className="flex items-center gap-2">
              <dt className="flex items-center gap-2"><StepMark step={step} state={state} textEntries={textEntries} />{t(stepLabels[step][state])}</dt>
              <dd className="font-semibold tabular-nums text-slate-900">{count}</dd>
            </div>
          ))}
          {hasAdmin && (
            <div className="flex items-center gap-2">
              <dt className="flex items-center gap-2"><Icon name="admin" className="size-4 shrink-0 text-indigo-700" />{t("Admin")}</dt>
              <dd className="font-semibold tabular-nums text-slate-900">{attendees.filter(({ role }) => role === "admin").length}</dd>
            </div>
          )}
        </dl>
      )}
      {roster.map(({ group, rows }) => (
        <section key={group} aria-labelledby={`attendees-${group}`} className="space-y-2">
          <h3 id={`attendees-${group}`} className="flex items-center gap-2 font-semibold text-slate-900">
            <span aria-hidden className={`flex size-8 shrink-0 items-center justify-center rounded-full ${groups[group].style}`}>
              <Icon name={groups[group].icon} className="size-4" />
            </span>
            {t(groups[group].label)} <span className="font-normal tabular-nums text-slate-600">({rows.length})</span>
          </h3>
          <ul className="grid items-start gap-2 sm:grid-cols-2">
            {rows.map(({ attendee, steps }) => (
              <li key={attendee.user_id} className="min-w-0 rounded-xl border border-slate-200">
                <details className="group">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 [&::-webkit-details-marker]:hidden">
                    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
                      <span className="min-w-0 break-words font-medium text-slate-900">{attendee.display_name || t("Participant")}</span>
                      {attendee.role === "admin" && (
                        <span role="img" aria-label={t("Admin")} title={t("Admin")} className="shrink-0 text-indigo-700"><Icon name="admin" className="size-4" /></span>
                      )}
                      {/* Rare, and no symbol says it clearly, so it stays a word. */}
                      {attendee.role !== "admin" && attendee.role !== "member" && (
                        <span className="text-xs">{t("Former member")}</span>
                      )}
                    </span>
                    {steps.map(({ step, state }) => (
                      <span key={step} role="img" aria-label={t(stepLabels[step][state])} title={t(stepLabels[step][state])} className="inline-flex shrink-0">
                        <StepMark step={step} state={state} textEntries={textEntries} />
                      </span>
                    ))}
                    <Icon name="chevronRight" className="size-4 shrink-0 text-slate-500 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
                  </summary>
                  <p className="px-3 pb-3 text-sm">
                    {[
                      roleLabel(attendee.role),
                      t(group === "participant" ? "Participant" : groups[group].label),
                      ...steps.map(({ step, state }) => t(stepLabels[step][state])),
                    ].join(" · ")}
                  </p>
                </details>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
