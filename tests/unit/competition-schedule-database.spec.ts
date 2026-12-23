import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const lead = "00000000-0000-4000-8000-000000000001";
const ana = "00000000-0000-4000-8000-000000000002";
const club = "00000000-0000-4000-8000-000000000010";
const contest = "00000000-0000-4000-8000-000000000020";

/** A remote competition in the given phase with the given deadlines (SQL expressions); Lead is admin, Ana a member. */
async function seed(db: TestDatabase, status: string, submission = "null", voting = "null") {
  await db.exec(`
    insert into auth.users(id,email) values ('${lead}','lead@example.com'),('${ana}','ana@example.com');
    insert into public.groups(id,name,created_by) values ('${club}','Club','${lead}');
    insert into public.group_members values ('${club}','${lead}','admin'),('${club}','${ana}','member');
    insert into public.competitions(id,group_id,name,event_type,status,submission_deadline,voting_deadline) values
      ('${contest}','${club}','Bake-off','remote','${status}',${submission},${voting});
  `);
}

const state = async (db: TestDatabase) => {
  await db.owner();
  const row = (await db.query<{ status: string; submission_open: boolean | null; voting_open: boolean | null }>(`
    select status, submission_deadline > clock_timestamp() as submission_open,
      voting_deadline > clock_timestamp() as voting_open
    from public.competitions where id = '${contest}'`)).rows[0];
  return row;
};
const runDeadlineWorker = async (db: TestDatabase) => {
  await db.owner();
  await db.query("select public.process_remote_competition_deadlines()");
};
/** Sets deadlines from a form that opened with the stored ones. */
const setDeadlines = (db: TestDatabase, submission: string, voting: string) =>
  db.query(`select public.set_competition_deadlines('${contest}', ${submission}, ${voting},
    (select submission_deadline from public.competitions where id = '${contest}'),
    (select voting_deadline from public.competitions where id = '${contest}'))`);

test("reopening submissions after the deadline worker closed them clears expired deadlines, so the worker does not close them again", async ({ db }) => {
  await seed(db, "voting", "now() - interval '2 hours'", "now() - interval '1 hour'");
  await db.as(lead);
  await db.query("select public.transition_competition($1, 'submission')", [contest]);
  await runDeadlineWorker(db);
  expect(await state(db)).toEqual({ status: "submission", submission_open: null, voting_open: null });
});

test("reopening submissions keeps deadlines that are still ahead", async ({ db }) => {
  await seed(db, "voting", "now() - interval '1 hour'", "now() + interval '1 day'");
  await db.as(lead);
  await db.query("select public.transition_competition($1, 'submission')", [contest]);
  expect(await state(db)).toEqual({ status: "submission", submission_open: null, voting_open: true });
});

test("an admin moves the deadlines of a running competition", async ({ db }) => {
  await seed(db, "submission", "now() + interval '1 hour'", "now() + interval '2 hours'");
  await db.as(lead);
  await setDeadlines(db, "now() + interval '1 day'", "now() + interval '2 days'");
  await runDeadlineWorker(db);
  expect(await state(db)).toEqual({ status: "submission", submission_open: true, voting_open: true });
});

test("extending the voting deadline in review lets voting reopen", async ({ db }) => {
  await seed(db, "review_pending", "now() - interval '2 days'", "now() - interval '1 day'");
  await db.as(lead);
  await setDeadlines(db, "now() - interval '2 days'", "now() + interval '1 day'");
  await db.query("select public.transition_competition($1, 'voting')", [contest]);
  expect(await state(db)).toEqual({ status: "voting", submission_open: false, voting_open: true });
});

test("deadlines are checked: admins only, a new deadline in the future, voting after submissions, submissions only while open", async ({ db }) => {
  await seed(db, "voting", "now() - interval '1 hour'", "now() + interval '1 hour'");
  await db.as(ana);
  await expect(setDeadlines(db, "now() - interval '1 hour'", "now() + interval '1 day'"))
    .rejects.toThrow("Competition administrator access required");
  await db.as(lead);
  await expect(setDeadlines(db, "now() - interval '1 hour'", "now() - interval '1 minute'"))
    .rejects.toThrow("Deadlines must be in the future");
  await expect(setDeadlines(db, "now() + interval '1 day'", "now() + interval '2 days'"))
    .rejects.toThrow("The submission deadline can only be changed while submissions are open");
  await db.owner();
  await db.exec(`update public.competitions set status = 'submission' where id = '${contest}'`);
  await db.as(lead);
  await expect(setDeadlines(db, "now() + interval '2 days'", "now() + interval '1 day'"))
    .rejects.toThrow("Voting deadline must be after the submission deadline");
});

test("a save from a form opened before another admin's change is refused", async ({ db }) => {
  await seed(db, "submission", "now() + interval '1 hour'", "now() + interval '2 hours'");
  await db.as(lead);
  await expect(db.query(`select public.set_competition_deadlines('${contest}',
    now() + interval '1 hour', now() + interval '1 day', now() + interval '1 minute', now() + interval '2 hours')`))
    .rejects.toThrow("The deadlines were changed meanwhile");
});

test("voting cannot be extended past a scheduled results publication", async ({ db }) => {
  await seed(db, "voting", "now() - interval '1 hour'", "now() + interval '1 hour'");
  await db.owner();
  await db.exec(`update public.competitions set results_publish_at = now() + interval '1 day' where id = '${contest}'`);
  await db.as(lead);
  await expect(setDeadlines(db, "now() - interval '1 hour'", "now() + interval '2 days'"))
    .rejects.toThrow("Voting must close before the scheduled results publication");
  await setDeadlines(db, "now() - interval '1 hour'", "now() + interval '12 hours'");
});

/** Saves the details form, opened with the stored times. */
const saveForm = (db: TestDatabase, submission: string, voting: string, publish: string, name = "Bake-off") =>
  db.query(`select public.save_competition_details_and_schedule('${contest}', '${name}', null, null, 5, null,
    ${submission}, ${voting}, ${publish}, c.submission_deadline, c.voting_deadline, c.results_publish_at)
    from public.competitions c where c.id = '${contest}'`);
const stored = async (db: TestDatabase) => {
  await db.owner();
  return (await db.query(`select name, submission_deadline, voting_deadline, results_publish_at
    from public.competitions where id = '${contest}'`)).rows[0];
};

test("an admin removes every time of a competition in voting, together with other details", async ({ db }) => {
  await seed(db, "voting", "now() - interval '1 hour'", "now() + interval '1 hour'");
  await db.exec(`update public.competitions set results_publish_at = now() + interval '1 day' where id = '${contest}'`);
  await db.as(lead);
  await saveForm(db, "null", "null", "null", "Cake-off");
  expect(await stored(db)).toEqual({ name: "Cake-off", submission_deadline: null, voting_deadline: null, results_publish_at: null });
});

test("a refused schedule saves none of the details", async ({ db }) => {
  await seed(db, "voting", "null", "now() + interval '1 hour'");
  await db.as(lead);
  await expect(saveForm(db, "null", "now() + interval '2 days'", "now() + interval '1 day'", "Cake-off"))
    .rejects.toThrow("Voting must close before the scheduled results publication");
  expect(await stored(db)).toMatchObject({ name: "Bake-off", results_publish_at: null });
});

test("results cannot be scheduled while voting has no deadline", async ({ db }) => {
  await seed(db, "voting");
  await db.as(lead);
  await expect(saveForm(db, "null", "null", "now() + interval '1 day'"))
    .rejects.toThrow("Voting must close before the scheduled results publication");
});

test("only admins save the schedule with the details", async ({ db }) => {
  await seed(db, "submission");
  await db.as(ana);
  await expect(saveForm(db, "null", "null", "null")).rejects.toThrow("Competition administrator access required");
});
