import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const lead = "00000000-0000-4000-8000-000000000001";
const ana = "00000000-0000-4000-8000-000000000002";
const club = "00000000-0000-4000-8000-000000000010";
const open = "00000000-0000-4000-8000-000000000020";
const draft = "00000000-0000-4000-8000-000000000021";
const openCategory = "00000000-0000-4000-8000-000000000040";
const draftCategory = "00000000-0000-4000-8000-000000000041";

/** A club with one competition open for entries and one still a draft; Lead is its admin, Ana a member. */
async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values ('${lead}','lead@example.com'),('${ana}','ana@example.com');
    insert into public.groups(id,name,created_by) values ('${club}','Club','${lead}');
    insert into public.group_members values ('${club}','${lead}','admin'),('${club}','${ana}','member');
    insert into public.competitions(id,group_id,name,event_type,status) values
      ('${open}','${club}','Open','remote','submission'),('${draft}','${club}','Draft','live','draft');
    insert into public.categories(id,competition_id,name) values
      ('${openCategory}','${open}','Taste'),('${draftCategory}','${draft}','Looks');
  `);
}

const ids = async (db: TestDatabase, sql: string) =>
  (await db.query<{ id: string }>(sql)).rows.map((row) => row.id);
const competitions = (db: TestDatabase) => ids(db, "select id from public.competitions order by id");
const categories = (db: TestDatabase) => ids(db, "select id from public.categories order by id");
const groupCounts = async (db: TestDatabase) => (await db.query(
  "select competition_count, active_competition_count, draft_competition_count from public.get_my_groups()")).rows[0];

test("members read neither a draft nor its categories; admins read both", async ({ db }) => {
  await seed(db);
  await db.as(ana);
  expect(await competitions(db)).toEqual([open]);
  expect(await categories(db)).toEqual([openCategory]);
  await db.as(lead);
  expect(await competitions(db)).toEqual([open, draft]);
  expect(await categories(db)).toEqual([openCategory, draftCategory]);
});

test("group counts leave drafts out for members and report them apart for admins", async ({ db }) => {
  await seed(db);
  await db.as(ana);
  expect(await groupCounts(db)).toEqual({ competition_count: 1, active_competition_count: 1, draft_competition_count: 0 });
  expect((await db.query("select competition_id from public.get_my_competition_progress()")).rows)
    .toEqual([{ competition_id: open }]);
  await db.as(lead);
  expect(await groupCounts(db)).toEqual({ competition_count: 2, active_competition_count: 1, draft_competition_count: 1 });
  expect((await db.query("select competition_id from public.get_my_competition_progress() order by competition_id")).rows)
    .toEqual([{ competition_id: open }, { competition_id: draft }]);
});

test("members cannot join a draft; its admins can", async ({ db }) => {
  await seed(db);
  await db.as(ana);
  await expect(db.query("select public.join_competition($1, 'participant')", [draft]))
    .rejects.toThrow("Competition not found or access denied");
  await db.as(lead);
  await db.query("select public.join_competition($1, 'audience')", [draft]);
});

test("members see the competition and can join once submissions open", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  await db.query("select public.transition_competition($1, 'submission')", [draft]);
  await db.as(ana);
  expect(await competitions(db)).toEqual([open, draft]);
  expect(await categories(db)).toEqual([openCategory, draftCategory]);
  expect(await groupCounts(db)).toEqual({ competition_count: 2, active_competition_count: 2, draft_competition_count: 0 });
  await db.query("select public.join_competition($1, 'participant')", [draft]);
});

test("a member's own role row in a draft stays hidden, as when a competition returns to draft", async ({ db }) => {
  await seed(db);
  // Joined before migration 47 made drafts unjoinable for members.
  await db.exec(`insert into public.competition_participants(competition_id,user_id,role) values
    ('${open}','${ana}','participant'),('${draft}','${ana}','participant'),('${draft}','${lead}','audience')`);
  await db.as(ana);
  expect(await ids(db, "select competition_id as id from public.competition_participants")).toEqual([open]);
  await db.as(lead);
  expect(await ids(db, "select competition_id as id from public.competition_participants")).toEqual([draft]);
});

const draftCalls = [
  "select * from public.get_my_submission($1)",
  "select * from public.get_my_ballot($1)",
  "select public.save_submission($1, null, 'Pie', '{}')",
  "select public.save_text_submission($1, null, 'Pie', 'Text')",
  `select public.save_ballot($1, 1, '[{"category_id":"${draftCategory}","score":1}]')`,
];

test("member RPCs answer a draft as an unknown competition, before any feature-specific error", async ({ db }) => {
  await seed(db);
  await db.exec(`insert into public.competition_participants(competition_id,user_id,role) values ('${draft}','${ana}','participant')`);
  await db.as(ana);
  for (const sql of draftCalls) {
    await expect(db.query(sql, [draft])).rejects.toThrow("Competition not found or access denied");
  }
});

test("admins calling the same RPCs on a draft reach the usual checks", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  expect((await db.query(draftCalls[0], [draft])).rows).toEqual([]);
  await expect(db.query(draftCalls[3], [draft])).rejects.toThrow("Text submissions are not enabled");
});
