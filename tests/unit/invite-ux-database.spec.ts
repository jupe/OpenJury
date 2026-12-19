import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const root = "00000000-0000-4000-8000-000000000001";
const lead = "00000000-0000-4000-8000-000000000002";
const robin = "00000000-0000-4000-8000-000000000003";
const kim = "00000000-0000-4000-8000-000000000004";
const group = "00000000-0000-4000-8000-000000000010";

async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email,raw_user_meta_data) values
      ('${root}','root@example.com','{}'),('${lead}','lead@example.com','{}'),
      ('${robin}','robin@users.openjury.invalid','{"display_name":"Robin Park"}'),
      ('${kim}','Kim@Example.com','{}');
    insert into auth.users(id,email,email_confirmed_at) values
      ('00000000-0000-4000-8000-000000000005','unconfirmed@example.com',null);
    insert into public.account_usernames(user_id,username) values ('${robin}','robin');
    insert into public.platform_admins values ('root@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Club','${lead}');
    insert into public.group_members values ('${group}','${lead}','admin'),('${group}','${robin}','member');
  `);
}

const find = async (db: TestDatabase, query: string) =>
  (await db.query("select * from public.find_account_for_group($1,$2)", [group, query])).rows;

test("pending invites flag registered, confirmed addresses", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  for (const email of ["kim@example.com", "new@example.com", "unconfirmed@example.com"]) {
    await db.query("select public.invite_group_member_by_email($1,$2)", [group, email]);
  }
  expect((await db.query("select email, registered from public.get_group_email_invites($1)", [group])).rows).toEqual([
    { email: "kim@example.com", registered: true },
    { email: "new@example.com", registered: false },
    { email: "unconfirmed@example.com", registered: false },
  ]);
});

test("only platform admins look accounts up, by exact username or email", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  await expect(find(db, "robin")).rejects.toThrow("Platform administrator access required");
  await db.as(root);
  expect(await find(db, " @Robin ")).toEqual([{ user_id: robin, display_name: "Robin Park", email: "robin@users.openjury.invalid", is_member: true }]);
  expect(await find(db, "robin")).toHaveLength(1);
  expect(await find(db, "KIM@example.com")).toEqual([{ user_id: kim, display_name: null, email: "Kim@Example.com", is_member: false }]);
  for (const partial of ["rob", "kim", "example.com", "%", "@", "", "@%"]) expect(await find(db, partial)).toEqual([]);
  await expect(db.query("select * from public.find_account_for_group($1,$2)", [robin, "robin"])).rejects.toThrow("Group not found");
});

test("accounts being deleted are not offered", async ({ db }) => {
  await seed(db);
  await db.exec(`insert into public.account_deletion_requests values ('${kim}')`);
  await db.as(root);
  expect(await find(db, "kim@example.com")).toEqual([]);
});
