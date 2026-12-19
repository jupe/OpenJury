import { expect, test, warmUp, type TestDatabase } from "./support/fixtures";
import { USERNAME_EMAIL_DOMAIN } from "../../lib/usernames";

const admin = "00000000-0000-4000-8000-000000000001";
const robin = "00000000-0000-4000-8000-000000000002";
const robinTwin = "00000000-0000-4000-8000-000000000003";
const group = "00000000-0000-4000-8000-000000000010";
const competition = "00000000-0000-4000-8000-000000000020";

/** Seeds a group with an admin and two username accounts, and returns a fresh invite token. */
async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values ('${admin}','lead@example.com'),
      ('${robin}','robin@users.openjury.invalid'),('${robinTwin}','robin2@users.openjury.invalid');
    insert into public.groups(id,name,created_by) values ('${group}','Club','${admin}');
    insert into public.group_members values ('${group}','${admin}','admin');
    insert into public.competitions(id,group_id,name,event_type) values ('${competition}','${group}','Bake-off','live');
  `);
  await db.as(admin);
  const token = (await db.query<{ token: string }>("select public.create_group_invite($1) token", [group])).rows[0].token;
  await db.owner();
  return token;
}

const register = (db: TestDatabase, token: string, user: string, username: string) =>
  db.query<{ id: string }>("select public.register_invited_account($1,$2,$3) id", [token, user, username]);

test.beforeAll(async ({ database }) => {
  await warmUp(database, async (db) => {
    const token = await seed(db);
    await db.as(admin);
    await db.query("select * from public.get_group_invite_links($1)", [group]);
    await db.query("select public.start_competition($1, true)", [competition]);
    await db.as("", "anon");
    await db.query("select * from public.get_invite_preview($1)", [token]);
    await db.as(robinTwin);
    await db.query("select * from public.get_group_invite($1)", [token]);
    await db.query("select public.accept_group_invite($1)", ["0".repeat(64)]).catch(() => undefined);
    await db.as("", "service_role");
    await register(db, token, robin, "robin");
    await db.query("select public.is_username_account_email('x')");
  });
});

test("the database and the app agree on the reserved username domain", async ({ db }) => {
  expect((await db.query("select public.username_email_domain() d")).rows[0]).toEqual({ d: USERNAME_EMAIL_DOMAIN });
  expect((await db.query("select public.is_username_account_email(' Robin@USERS.openjury.invalid ') a, "
    + "public.is_username_account_email('robin@openjury.invalid') b")).rows[0]).toEqual({ a: true, b: false });
});

test("invite links expire seven days after creation", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  const links = (await db.query<{ expires_at: Date; created_at: Date }>("select * from public.get_group_invite_links($1)", [group])).rows;
  expect(links).toHaveLength(1);
  expect((links[0].expires_at.getTime() - links[0].created_at.getTime()) / 86_400_000).toBeCloseTo(7, 3);
});

test("the token alone previews the group before sign-in, and only the server registers accounts", async ({ db }) => {
  const token = await seed(db);
  await db.as("", "anon");
  expect((await db.query("select group_name from public.get_invite_preview($1)", [token])).rows).toEqual([{ group_name: "Club" }]);
  expect((await db.query("select * from public.get_invite_preview($1)", ["0".repeat(64)])).rows).toEqual([]);
  await expect(register(db, token, robin, "robin")).rejects.toThrow();
  await db.as(robin);
  await expect(register(db, token, robin, "robin")).rejects.toThrow();
});

test("registration joins the group once per unique, well-formed username", async ({ db }) => {
  const token = await seed(db);
  await db.as("", "service_role");
  await expect(register(db, token, robin, "someone-else")).rejects.toThrow("Account not found");
  expect((await register(db, token, robin, " Robin ")).rows[0].id).toBe(group);
  // A username is registered once, and stays unique even if Auth allowed a second account.
  await expect(register(db, token, robin, "robin")).rejects.toThrow("already taken");
  await db.owner();
  for (const username of ["ROBIN", "robin", "a..b"]) {
    await expect(db.exec(`insert into public.account_usernames values ('${robinTwin}','${username}')`)).rejects.toThrow();
  }
  expect((await db.query(`select role from public.group_members where user_id = '${robin}'`)).rows).toEqual([{ role: "member" }]);
});

test("reserved addresses get no competition start emails", async ({ db }) => {
  const token = await seed(db);
  await db.as("", "service_role");
  await register(db, token, robin, "robin");
  await db.as(admin);
  await db.query("select public.start_competition($1, true)", [competition]);
  await db.owner();
  expect((await db.query("select email from public.competition_start_email_outbox")).rows).toEqual([{ email: "lead@example.com" }]);
});

test("expired links stop working everywhere", async ({ db }) => {
  const token = await seed(db);
  await db.exec("update public.group_invites set expires_at = now() - interval '1 second'");
  await db.as("", "anon");
  expect((await db.query("select * from public.get_invite_preview($1)", [token])).rows).toEqual([]);
  await db.as(robinTwin);
  expect((await db.query("select * from public.get_group_invite($1)", [token])).rows).toEqual([]);
  await expect(db.query("select public.accept_group_invite($1)", [token])).rejects.toThrow("invalid or has been revoked");
  await db.as("", "service_role");
  await expect(register(db, token, robinTwin, "robin2")).rejects.toThrow("invalid or has expired");
  await db.as(admin);
  expect((await db.query("select * from public.get_group_invite_links($1)", [group])).rows).toEqual([]);
});

test("deleting an account frees its username", async ({ db }) => {
  const token = await seed(db);
  await db.as("", "service_role");
  await register(db, token, robin, "robin");
  await db.owner();
  await db.exec(`delete from auth.users where id = '${robin}'`);
  expect((await db.query("select count(*)::int n from public.account_usernames")).rows[0]).toEqual({ n: 0 });
});
