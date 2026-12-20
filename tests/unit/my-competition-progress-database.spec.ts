import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const lead = "00000000-0000-4000-8000-000000000001";
const ana = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const club = "00000000-0000-4000-8000-000000000010";
const choir = "00000000-0000-4000-8000-000000000011";
const elsewhere = "00000000-0000-4000-8000-000000000012";
const open = "00000000-0000-4000-8000-000000000020";
const published = "00000000-0000-4000-8000-000000000021";
const scheduled = "00000000-0000-4000-8000-000000000022";
const hidden = "00000000-0000-4000-8000-000000000023";
const entry = "00000000-0000-4000-8000-000000000030";

/**
 * Ana belongs to two groups: an open competition she joined in one, a
 * published one with a ranked entry and a published one without entries in
 * the other. A third group's competition is not hers.
 */
async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values ('${lead}','lead@example.com'),('${ana}','ana@example.com'),('${outsider}','out@example.com');
    insert into public.groups(id,name,created_by) values ('${club}','Club','${lead}'),('${choir}','Choir','${lead}'),('${elsewhere}','Else','${outsider}');
    insert into public.group_members values ('${club}','${lead}','admin'),('${club}','${ana}','member'),
      ('${choir}','${lead}','admin'),('${choir}','${ana}','member'),('${elsewhere}','${outsider}','admin');
    insert into public.competitions(id,group_id,name,event_type,status,results_publish_at) values
      ('${open}','${club}','Open','live','submission',null),
      ('${published}','${choir}','Published','live','results_published',null),
      ('${scheduled}','${choir}','Scheduled','live','results_published','2026-12-01T10:00:00Z'),
      ('${hidden}','${elsewhere}','Hidden','live','submission',null);
    insert into public.competition_participants(competition_id,user_id,role) values ('${open}','${ana}','participant');
    insert into public.entries(id,competition_id,creator_id,title) values ('${entry}','${published}','${lead}','Pie');
    insert into public.published_competition_results(competition_id,entry_id,rank,score,vote_count,title,creator_id,published_at)
      values ('${published}','${entry}',1,4,1,'Pie','${lead}','2026-12-18T10:00:00Z');
  `);
}

test("members get progress for every competition in all their groups, with when results were published", async ({ db }) => {
  await seed(db);
  await db.as(ana);
  const rows = (await db.query<{ competition_id: string; joined_count: number; submitted_count: number; finished_at: Date | null }>(
    "select competition_id, joined_count, submitted_count, finished_at from public.get_my_competition_progress() order by competition_id")).rows;
  expect(rows).toEqual([
    { competition_id: open, joined_count: 1, submitted_count: 0, finished_at: null },
    { competition_id: published, joined_count: 0, submitted_count: 0, finished_at: new Date("2026-12-18T10:00:00Z") },
    // Published without ranked entries: the schedule stands in.
    { competition_id: scheduled, joined_count: 0, submitted_count: 0, finished_at: new Date("2026-12-01T10:00:00Z") },
  ]);
});

test("signed-out visitors are refused, and people without groups get nothing", async ({ db }) => {
  await seed(db);
  await db.as("", "anon");
  await expect(db.query("select * from public.get_my_competition_progress()")).rejects.toThrow();
  await db.owner();
  await db.exec("insert into auth.users(id,email) values ('00000000-0000-4000-8000-000000000009','new@example.com')");
  await db.as("00000000-0000-4000-8000-000000000009");
  expect((await db.query("select * from public.get_my_competition_progress()")).rows).toEqual([]);
});
