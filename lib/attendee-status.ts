/** An attendee as the admin roster sees them. `role` is the group role; `takesPartAs` the competition role. */
export type RosterAttendee = {
  user_id: string;
  display_name: string;
  role: string;
  has_submission: boolean;
  has_voted: boolean;
  takesPartAs?: "participant" | "audience";
};

/** `waiting`: can still be done in this phase. `missed`: the phase for it is over. */
export type StepState = "done" | "waiting" | "missed";
export type AttendeeStep = { step: "entry" | "vote"; state: StepState };
export type RosterGroup = "participant" | "audience" | "none";

/** People without a role (such as former members) are placed by what they did. */
export function rosterGroupOf(attendee: RosterAttendee): RosterGroup {
  return attendee.takesPartAs ?? (attendee.has_submission ? "participant" : attendee.has_voted ? "audience" : "none");
}

/**
 * The steps worth a symbol: those done, and those this person is expected to
 * do now or should have done. A step that is not theirs, or whose phase has
 * not started, is left out rather than shown as missing.
 */
export function attendeeSteps(attendee: RosterAttendee, status: string, participantsVote: boolean): AttendeeStep[] {
  const votingOver = status === "review_pending" || status === "results_published";
  const steps: AttendeeStep[] = [];
  if (attendee.has_submission) steps.push({ step: "entry", state: "done" });
  else if (attendee.takesPartAs === "participant" && status !== "draft") {
    steps.push({ step: "entry", state: status === "submission" ? "waiting" : "missed" });
  }
  const canVote = attendee.takesPartAs === "audience" || (attendee.takesPartAs === "participant" && participantsVote);
  if (attendee.has_voted) steps.push({ step: "vote", state: "done" });
  else if (canVote && (status === "voting" || votingOver)) {
    steps.push({ step: "vote", state: votingOver ? "missed" : "waiting" });
  }
  return steps;
}

/** The roster by how people take part, whoever is still awaited first, then by name. Empty groups are left out. */
export function groupRoster(attendees: RosterAttendee[], status: string, participantsVote: boolean, locale: string) {
  const collator = new Intl.Collator(locale);
  const rows = attendees.map((attendee) => {
    const steps = attendeeSteps(attendee, status, participantsVote);
    return { attendee, steps, waiting: steps.some(({ state }) => state === "waiting") };
  }).sort((a, b) => Number(b.waiting) - Number(a.waiting)
    || collator.compare(a.attendee.display_name, b.attendee.display_name));
  return (["participant", "audience", "none"] as const)
    .map((group) => ({ group, rows: rows.filter(({ attendee }) => rosterGroupOf(attendee) === group) }))
    .filter(({ rows: members }) => members.length > 0);
}
