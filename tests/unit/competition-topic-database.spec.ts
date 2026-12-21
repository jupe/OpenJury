import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const admin = "00000000-0000-4000-8000-000000000001";
const member = "00000000-0000-4000-8000-000000000002";
const group = "00000000-0000-4000-8000-000000000010";
const draft = "00000000-0000-4000-8000-000000000020";
const open = "00000000-0000-4000-8000-000000000021";

async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values ('${admin}','lead@example.com'),('${member}','member@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Club','${admin}');
    insert into public.group_members values ('${group}','${admin}','admin'),('${group}','${member}','member');
    insert into public.competitions(id,group_id,name,event_type) values
      ('${draft}','${group}','Bake-off','live'),('${open}','${group}','Photo walk','remote');
    update public.competitions set status = 'submission' where id = '${open}';
  `);
}

/** Saves the draft as the current user, changing only its topic. */
const saveTopic = (db: TestDatabase, id: string | null, topic: string | null) => db.query(
  `select public.save_draft_competition($1, $2, 'Bake-off', 'live', null, null,
     '[{"name":"Taste","max_score":5}]'::jsonb, p_topic => $3) as id`, [id, group, topic]);

const topicOf = async (db: TestDatabase, id: string) =>
  (await db.query<{ topic: string }>("select topic from public.competitions where id = $1", [id])).rows[0].topic;

test("competitions default to the 'other' topic and only accept known topics", async ({ db }) => {
  await seed(db);
  expect(await topicOf(db, draft)).toBe("other");
  await expect(db.exec(`update public.competitions set topic = 'sports' where id = '${draft}'`))
    .rejects.toThrow("competitions_topic_check");
});

test("a group admin saves a draft with its topic", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await saveTopic(db, draft, "baking");
  expect(await topicOf(db, draft)).toBe("baking");
});

test("saving a draft without a topic keeps the saved one", async ({ db }) => {
  await seed(db);
  await db.exec(`update public.competitions set topic = 'music' where id = '${draft}'`);
  await db.as(admin);
  await saveTopic(db, draft, null);
  expect(await topicOf(db, draft)).toBe("music");
});

test("unknown topics are refused before anything is saved", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await expect(saveTopic(db, draft, "sports")).rejects.toThrow("Unknown competition topic");
});

test("members cannot change a topic", async ({ db }) => {
  await seed(db);
  await db.as(member);
  await expect(saveTopic(db, draft, "music")).rejects.toThrow();
});

test("seasonal themes save like the subject ones", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await saveTopic(db, draft, "christmas");
  expect(await topicOf(db, draft)).toBe("christmas");
  const { rows } = await db.query<{ known: boolean }>(
    "select public.is_competition_topic(theme) as known from unnest(array['spring','summer','autumn','winter','sports']) as theme");
  expect(rows.map((row) => row.known)).toEqual([true, true, true, true, false]);
});

test("draft saves refuse an open competition", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await expect(saveTopic(db, open, "music")).rejects.toThrow();
});

/** Saves an open competition's details as the current user, with a theme. */
const saveDetails = (db: TestDatabase, topic: string | null) => db.query(
  "select public.save_competition_details($1, 'Photo walk', null, null, null, $2)", [open, topic]);

test("admins change an open competition's theme with its details", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await saveDetails(db, "christmas");
  expect(await topicOf(db, open)).toBe("christmas");
  await saveDetails(db, null);
  expect(await topicOf(db, open)).toBe("christmas");
  await expect(saveDetails(db, "sports")).rejects.toThrow("Unknown competition topic");
  expect(await topicOf(db, open)).toBe("christmas");
});

test("members cannot change an open competition's theme", async ({ db }) => {
  await seed(db);
  await db.as(member);
  await expect(saveDetails(db, "winter")).rejects.toThrow("Group administrator access required");
  await db.owner();
  expect(await topicOf(db, open)).toBe("other");
});

test("the wrapped draft save cannot be called directly", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await expect(db.query("select public.save_draft_competition_scheduled($1,$2,'x','live',null,null,'[]'::jsonb)", [draft, group]))
    .rejects.toThrow("permission denied");
  await expect(db.query("select public.save_competition_details_photo_limit($1,'x',null,null,null)", [open]))
    .rejects.toThrow("permission denied");
});
