import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const lead = "00000000-0000-4000-8000-000000000001";
const ana = "00000000-0000-4000-8000-000000000002";
const club = "00000000-0000-4000-8000-000000000010";
const competition = "00000000-0000-4000-8000-000000000020";

/** A club with Lead as its admin and Ana as a member. */
async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email,email_confirmed_at) values
      ('${lead}','lead@example.com',now()),('${ana}','ana@example.com',now());
    insert into public.groups(id,name,created_by) values ('${club}','Club','${lead}');
    insert into public.group_members values ('${club}','${lead}','admin'),('${club}','${ana}','member');
  `);
}

const groupLocale = async (db: TestDatabase) =>
  (await db.query<{ default_locale: string }>("select default_locale from public.groups where id = $1", [club])).rows[0]?.default_locale;
const setLocale = (db: TestDatabase, locale: string | null) =>
  db.query("select public.set_group_default_locale($1, $2)", [club, locale]);

test("groups default to Finnish, and only an admin changes the language to a supported one", async ({ db }) => {
  await seed(db);
  await db.as(ana);
  expect(await groupLocale(db)).toBe("fi");
  await expect(setLocale(db, "en")).rejects.toThrow("Group administrator access required");
  await db.as(lead);
  for (const invalid of ["sv", null]) await expect(setLocale(db, invalid)).rejects.toThrow("Group language must be en or fi");
  await setLocale(db, "en");
  await db.as(ana);
  expect(await groupLocale(db)).toBe("en");
});

test("the invite preview carries the group's language", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  const token = (await db.query<{ token: string }>("select public.create_group_invite($1) token", [club])).rows[0].token;
  await setLocale(db, "en");
  await db.as("", "anon");
  expect((await db.query("select group_name, default_locale from public.get_invite_preview($1)", [token])).rows)
    .toEqual([{ group_name: "Club", default_locale: "en" }]);
});

test("competition start emails use the group's language", async ({ db }) => {
  await seed(db);
  await db.exec(`insert into public.competitions(id,group_id,name,event_type) values ('${competition}','${club}','Bake-off','live')`);
  await db.as(lead);
  await db.query("select public.start_competition($1, true)", [competition]);
  await db.as("", "service_role");
  const claim = async () => (await db.query<{ payload: { subject: string; text: string } }>(
    "select payload from public.claim_competition_start_email($1, 'jury@example.com', 'https://jury.example.com')", [competition])).rows[0].payload;
  const finnish = await claim();
  expect(finnish.subject).toBe("Kilpailu alkoi: Bake-off");
  expect(finnish.text).toBe('Kilpailu "Bake-off" ryhmässä "Club" on alkanut. Osallistuminen on nyt avoinna.\n\n'
    + `https://jury.example.com/competition/${competition}`);
  await db.owner();
  await db.exec(`update public.groups set default_locale = 'en' where id = '${club}'`);
  await db.as("", "service_role");
  expect((await claim()).subject).toBe("Competition started: Bake-off");
});

test("platform admins see each group's language in the platform groups list", async ({ db }) => {
  await seed(db);
  await db.exec("insert into public.platform_admins values ('lead@example.com')");
  await db.as(ana);
  await expect(db.query("select * from public.get_platform_groups()")).rejects.toThrow("Platform administrator access required");
  await db.as(lead);
  const list = async () => (await db.query("select name, member_count, admin_count, my_role, competition_count, default_locale from public.get_platform_groups()")).rows;
  expect(await list()).toEqual([{ name: "Club", member_count: 2, admin_count: 1, my_role: "admin", competition_count: 0, default_locale: "fi" }]);
  await setLocale(db, "en");
  expect((await list())[0].default_locale).toBe("en");
});
