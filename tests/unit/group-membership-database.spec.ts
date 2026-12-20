import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const platformAdmin = "00000000-0000-4000-8000-000000000001";
const groupAdmin = "00000000-0000-4000-8000-000000000002";
const registered = "00000000-0000-4000-8000-000000000003";
const other = "00000000-0000-4000-8000-000000000004";
const group = "00000000-0000-4000-8000-000000000010";

async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values
      ('${platformAdmin}','root@example.com'),('${groupAdmin}','lead@example.com'),('${other}','other@example.com');
    -- Confirmed before any invitation: a test runs in one transaction, where now() never moves.
    insert into auth.users(id,email,email_confirmed_at) values ('${registered}','Robin@Example.com',now() - interval '1 day');
    insert into public.platform_admins values ('root@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Club','${groupAdmin}');
    insert into public.group_members values ('${group}','${groupAdmin}','admin');
  `);
}

const invite = (db: TestDatabase, email: string) =>
  db.query("select public.invite_group_member_by_email($1, $2)", [group, email]);
const add = (db: TestDatabase, ...args: unknown[]) =>
  db.query(`select public.platform_admin_add_group_member(${args.map((_, i) => `$${i + 1}`).join(",")})`, args);

async function members(db: TestDatabase) {
  await db.owner();
  return (await db.query<{ user_id: string; role: string }>(
    `select user_id, role from public.group_members where group_id = '${group}' order by user_id`)).rows;
}

test("group admins invite registered accounts by email, but not current members", async ({ db }) => {
  await seed(db);
  await db.as(groupAdmin);
  await invite(db, " robin@example.com ");
  await expect(invite(db, "lead@example.com")).rejects.toThrow("already a member");
  expect((await db.query("select email from public.get_group_email_invites($1)", [group])).rows)
    .toEqual([{ email: "robin@example.com" }]);
});

test("a registered owner accepts on the dashboard instead of joining silently, and cannot be invited again", async ({ db }) => {
  await seed(db);
  await db.as(groupAdmin);
  await invite(db, "robin@example.com");
  await db.as(registered);
  expect((await db.query<{ n: number }>("select public.claim_group_invites() n")).rows[0].n).toBe(0);
  expect((await db.query("select group_name, invited_by_name from public.get_my_group_invitations()")).rows)
    .toEqual([{ group_name: "Club", invited_by_name: "lead@example.com" }]);
  expect((await db.query<{ id: string }>("select public.accept_my_group_invitation($1) id", [group])).rows[0].id).toBe(group);
  expect((await db.query("select * from public.get_my_group_invitations()")).rows).toEqual([]);
  expect(await members(db)).toEqual([{ user_id: groupAdmin, role: "admin" }, { user_id: registered, role: "member" }]);
  await db.as(groupAdmin);
  await expect(invite(db, "robin@example.com")).rejects.toThrow("already a member");
});

test("only platform admins add members directly, with a valid role, account and group", async ({ db }) => {
  await seed(db);
  await db.as(groupAdmin);
  await expect(add(db, group, other)).rejects.toThrow("Platform administrator access required");
  await db.as(platformAdmin);
  await expect(add(db, group, other, "owner")).rejects.toThrow("Invalid role");
  await expect(add(db, group, platformAdmin.replace(/1$/, "9"))).rejects.toThrow("Account not found");
  await expect(add(db, other, other)).rejects.toThrow("Group not found");
});

test("a direct addition fulfils the pending invitation without the platform admin joining", async ({ db }) => {
  await seed(db);
  await db.as(groupAdmin);
  await invite(db, "other@example.com");
  await db.as(platformAdmin);
  await add(db, group, other, "admin");
  await expect(add(db, group, groupAdmin)).rejects.toThrow("already a member");
  expect(await members(db)).toEqual([{ user_id: groupAdmin, role: "admin" }, { user_id: other, role: "admin" }]);
  expect((await db.query("select count(*)::int n from public.group_email_invites")).rows[0]).toEqual({ n: 0 });
});
