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
