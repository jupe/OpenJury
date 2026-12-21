import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const lead = "00000000-0000-4000-8000-000000000001";
const ana = "00000000-0000-4000-8000-000000000002";
const ben = "00000000-0000-4000-8000-000000000003";
const club = "00000000-0000-4000-8000-000000000010";
const published = "00000000-0000-4000-8000-000000000020";
const review = "00000000-0000-4000-8000-000000000021";
const [anaEntry, benEntry, leadEntry, anaPending] = ["30", "31", "32", "33"].map((n) => `00000000-0000-4000-8000-0000000000${n}`);

/**
 * In one published competition Ana placed 2nd of 2 ranked entries and Ben
 * was disqualified; a competition still in review has no published place.
 */
async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values ('${lead}','lead@example.com'),('${ana}','ana@example.com'),('${ben}','ben@example.com');
    insert into public.groups(id,name,created_by) values ('${club}','Club','${lead}');
    insert into public.group_members values ('${club}','${lead}','admin'),('${club}','${ana}','member'),('${club}','${ben}','member');
    insert into public.competitions(id,group_id,name,event_type,status) values
      ('${published}','${club}','Bake-off','live','results_published'),
      ('${review}','${club}','Photo walk','live','review_pending');
    insert into public.entries(id,competition_id,creator_id,title) values
      ('${anaEntry}','${published}','${ana}','Tart'),('${benEntry}','${published}','${ben}','Pie'),
      ('${leadEntry}','${published}','${lead}','Cake'),('${anaPending}','${review}','${ana}','Frost');
    insert into public.published_competition_results(competition_id,entry_id,rank,score,vote_count,title,creator_id,is_disqualified) values
      ('${published}','${leadEntry}',1,5,2,'Cake','${lead}',false),
      ('${published}','${anaEntry}',2,4,2,'Tart','${ana}',false),
      ('${published}','${benEntry}',3,0,0,'Pie','${ben}',true);
  `);
}

const results = (db: TestDatabase) => db.query<{ competition_id: string; rank: number }>(
  "select competition_id, rank from public.get_my_competition_results()");

test("members get their own place in published competitions", async ({ db }) => {
  await seed(db);
  await db.as(ana);
  expect((await results(db)).rows).toEqual([{ competition_id: published, rank: 2 }]);
});

test("disqualified entries and groups left behind give no place", async ({ db }) => {
  await seed(db);
  await db.as(ben);
  expect((await results(db)).rows).toEqual([]);
  await db.owner();
  await db.exec(`delete from public.group_members where user_id = '${ana}'`);
  await db.as(ana);
  expect((await results(db)).rows).toEqual([]);
});

test("signed-out visitors cannot ask", async ({ db }) => {
  await seed(db);
  await db.as("", "anon");
  await expect(results(db)).rejects.toThrow();
});

test("only group admins see how many ballots each published entry got", async ({ db }) => {
  await seed(db);
  const counts = (db: TestDatabase) => db.query<{ title: string; vote_count: number | null }>(
    `select title, vote_count from public.get_published_competition_results('${published}') order by rank`);
  await db.as(ana);
  expect((await counts(db)).rows).toEqual([
    { title: "Cake", vote_count: null }, { title: "Tart", vote_count: null }, { title: "Pie", vote_count: null },
  ]);
  await db.as(lead);
  expect((await counts(db)).rows).toEqual([
    { title: "Cake", vote_count: 2 }, { title: "Tart", vote_count: 2 }, { title: "Pie", vote_count: 0 },
  ]);
});
