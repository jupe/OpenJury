import { expect, test } from "@playwright/test";
import { attendeeSteps, groupRoster, rosterGroupOf, type RosterAttendee } from "../../lib/attendee-status";

const person = (values: Partial<RosterAttendee> = {}): RosterAttendee => ({
  user_id: "1", display_name: "Ana", role: "member", has_submission: false, has_voted: false, ...values,
});

test("a participant's entry is awaited while submissions are open and missed afterwards", () => {
  const ana = person({ takesPartAs: "participant" });
  expect(attendeeSteps(ana, "draft", false)).toEqual([]);
  expect(attendeeSteps(ana, "submission", false)).toEqual([{ step: "entry", state: "waiting" }]);
  expect(attendeeSteps(ana, "voting", false)).toEqual([{ step: "entry", state: "missed" }]);
  expect(attendeeSteps({ ...ana, has_submission: true }, "voting", false)).toEqual([{ step: "entry", state: "done" }]);
});

test("a vote is awaited only during voting, and only from people who may vote", () => {
  const audience = person({ takesPartAs: "audience" });
  expect(attendeeSteps(audience, "submission", false)).toEqual([]);
  expect(attendeeSteps(audience, "voting", false)).toEqual([{ step: "vote", state: "waiting" }]);
  expect(attendeeSteps(audience, "review_pending", false)).toEqual([{ step: "vote", state: "missed" }]);
  expect(attendeeSteps(audience, "results_published", false)).toEqual([{ step: "vote", state: "missed" }]);
  const entrant = person({ takesPartAs: "participant", has_submission: true });
  expect(attendeeSteps(entrant, "voting", true)).toEqual([{ step: "entry", state: "done" }, { step: "vote", state: "waiting" }]);
  expect(attendeeSteps(person(), "voting", true)).toEqual([]);
});

test("people without a role are placed by what they did", () => {
  expect(rosterGroupOf(person({ has_submission: true }))).toBe("participant");
  expect(rosterGroupOf(person({ has_voted: true }))).toBe("audience");
  expect(rosterGroupOf(person())).toBe("none");
});

test("groups list whoever is awaited first, then by name, without empty groups", () => {
  const roster = groupRoster([
    person({ user_id: "1", display_name: "Bo", takesPartAs: "participant", has_submission: true }),
    person({ user_id: "2", display_name: "Aki", takesPartAs: "participant", has_submission: true }),
    person({ user_id: "3", display_name: "Zoe", takesPartAs: "participant" }),
    person({ user_id: "4", display_name: "Lee" }),
  ], "submission", false, "en");
  expect(roster.map(({ group, rows }) => [group, rows.map(({ attendee }) => attendee.display_name)])).toEqual([
    ["participant", ["Zoe", "Aki", "Bo"]],
    ["none", ["Lee"]],
  ]);
});
