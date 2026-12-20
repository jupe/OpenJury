import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const admin = "00000000-0000-4000-8000-000000000001";
const ana = "00000000-0000-4000-8000-000000000002";
const ben = "00000000-0000-4000-8000-000000000003";
const viewer = "00000000-0000-4000-8000-000000000004";
const outsider = "00000000-0000-4000-8000-000000000005";
const group = "00000000-0000-4000-8000-000000000010";
const otherGroup = "00000000-0000-4000-8000-000000000011";
const voting = "00000000-0000-4000-8000-000000000020";
const draft = "00000000-0000-4000-8000-000000000021";
const elsewhere = "00000000-0000-4000-8000-000000000022";
const category = "00000000-0000-4000-8000-000000000040";
const anaEntry = "00000000-0000-4000-8000-000000000030";
const benEntry = "00000000-0000-4000-8000-000000000031";

/**
 * A voting competition where Ana and Ben submitted and may vote, and a viewer
 * scores: the viewer and Ana have voted on every entry they may, Ben has not.
 */
async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values ('${admin}','lead@example.com'),('${ana}','ana@example.com'),
      ('${ben}','ben@example.com'),('${viewer}','viewer@example.com'),('${outsider}','outsider@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Club','${admin}'),('${otherGroup}','Other','${outsider}');
    insert into public.group_members values ('${group}','${admin}','admin'),('${group}','${ana}','member'),
      ('${group}','${ben}','member'),('${group}','${viewer}','member'),('${otherGroup}','${outsider}','admin');
    insert into public.competitions(id,group_id,name,event_type,allow_participant_voting,status) values
      ('${voting}','${group}','Bake-off','remote',true,'voting'),('${draft}','${group}','Next one','live',false,'draft'),
      ('${elsewhere}','${otherGroup}','Not ours','live',false,'draft');
    insert into public.categories(id,competition_id,name) values ('${category}','${voting}','Taste');
    insert into public.competition_participants(competition_id,user_id,role) values
      ('${voting}','${ana}','participant'),('${voting}','${ben}','participant'),('${voting}','${viewer}','audience');
    insert into public.entries(id,competition_id,creator_id,title) values
      ('${anaEntry}','${voting}','${ana}','Pie'),('${benEntry}','${voting}','${ben}','Cake');
    insert into public.votes(entry_id,voter_id,category_id,score) values
      ('${benEntry}','${ana}','${category}',4),('${anaEntry}','${viewer}','${category}',3),('${benEntry}','${viewer}','${category}',5);
  `);
}

const progress = (db: TestDatabase) => db.query(
  "select * from public.get_group_competition_progress($1) order by competition_id", [group]);

const votingTotals = { competition_id: voting, joined_count: 3, participant_count: 2, submitted_count: 2, complete_ballot_count: 2, eligible_voter_count: 3 };

test("every group member sees totals for each of the group's competitions that left draft", async ({ db }) => {
  await seed(db);
  await db.as(viewer);
  expect((await progress(db)).rows).toEqual([votingTotals]);
});

test("group admins also see their drafts' totals, and the admin panel counts the same way", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  expect((await progress(db)).rows).toEqual([
    votingTotals,
    { competition_id: draft, joined_count: 0, participant_count: 0, submitted_count: 0, complete_ballot_count: 0, eligible_voter_count: 0 },
  ]);
  // The admin panel counts the same way.
  expect((await db.query("select * from public.get_admin_competition_participation_progress($1)", [voting])).rows)
    .toEqual([{ joined_count: 3, participant_count: 2, submitted_count: 2, complete_ballot_count: 2, eligible_voter_count: 3 }]);
});

test("people outside the group, signed-out visitors, and direct calls to the counter are refused", async ({ db }) => {
  await seed(db);
  await db.as(outsider);
  await expect(progress(db)).rejects.toThrow("Group membership required");
  await db.as("", "anon");
  await expect(progress(db)).rejects.toThrow();
  await db.as(viewer);
  await expect(db.query("select * from public.competition_participation_counts($1)", [voting])).rejects.toThrow();
  await db.as(viewer);
  await expect(db.query("select * from public.get_admin_competition_participation_progress($1)", [voting]))
    .rejects.toThrow("administrator access required");
});
