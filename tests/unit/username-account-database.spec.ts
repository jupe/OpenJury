import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const admin = "00000000-0000-4000-8000-000000000001";
const robin = "00000000-0000-4000-8000-000000000002";
const ordinary = "00000000-0000-4000-8000-000000000003";
const group = "00000000-0000-4000-8000-000000000010";
const competition = "00000000-0000-4000-8000-000000000020";

async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values ('${admin}','root@example.com'),
      ('${robin}','robin@users.openjury.invalid'),('${ordinary}','taken@example.com');
    insert into public.platform_admins values ('root@example.com');
    insert into public.account_usernames(user_id, username) values ('${robin}','robin');
    insert into public.groups(id,name,created_by) values ('${group}','Club','${admin}');
    insert into public.group_members values ('${group}','${admin}','admin'),('${group}','${robin}','member');
    insert into public.competitions(id,group_id,name,event_type) values ('${competition}','${group}','Bake-off','live');
  `);
}

const start = (db: TestDatabase, email: string, hash = "right", user = robin) =>
  db.query("select public.start_account_email_verification($1,$2,$3)", [user, email, hash]);
const confirm = async (db: TestDatabase, hash: string) =>
  (await db.query<{ r: { status: string; email?: string } }>("select public.confirm_account_email_verification($1,$2) r", [robin, hash])).rows[0].r;

test("only the server resolves usernames to their current email", async ({ db }) => {
  await seed(db);
  for (const role of ["anon", "authenticated"] as const) {
    await db.as(robin, role);
    await expect(db.query("select public.get_username_sign_in_email('robin')")).rejects.toThrow();
    await expect(db.query("select public.get_account_username($1)", [robin])).rejects.toThrow();
    await expect(start(db, "robin@example.com", "h")).rejects.toThrow();
  }
  await db.as("", "service_role");
  expect((await db.query("select public.get_username_sign_in_email(' Robin ') e")).rows[0]).toEqual({ e: "robin@users.openjury.invalid" });
  expect((await db.query("select public.get_username_sign_in_email('nobody') e")).rows[0]).toEqual({ e: null });
  expect((await db.query("select public.get_account_username($1) u", [robin])).rows[0]).toEqual({ u: "robin" });
  expect((await db.query("select public.get_account_username($1) u", [ordinary])).rows[0]).toEqual({ u: null });
});

test("only username accounts add an email, and only a real, unused address", async ({ db }) => {
  await seed(db);
  await db.as("", "service_role");
  await expect(start(db, "x@example.com", "h", ordinary)).rejects.toThrow("Only username accounts");
  for (const email of ["not-an-email", "other@users.openjury.invalid"]) {
    await expect(start(db, email, "h")).rejects.toThrow("valid email");
  }
  await expect(start(db, "TAKEN@example.com", "h")).rejects.toThrow("already used");
});

test("a verification code confirms the normalized address once", async ({ db }) => {
  await seed(db);
  await db.as("", "service_role");
  await start(db, " Robin@Example.com ");
  expect(await confirm(db, "wrong")).toEqual({ status: "wrong" });
  expect(await confirm(db, "right")).toEqual({ status: "ok", email: "robin@example.com" });
  expect(await confirm(db, "right")).toEqual({ status: "expired" });
});

test("wrong guesses are counted, and expired codes stop working", async ({ db }) => {
  await seed(db);
  await db.as("", "service_role");
  await start(db, "robin@example.com");
  for (let attempt = 0; attempt < 5; attempt++) expect(await confirm(db, "wrong")).toEqual({ status: "wrong" });
  expect(await confirm(db, "right")).toEqual({ status: "expired" });
  await start(db, "robin@example.com");
  await db.owner();
  await db.exec("update public.account_email_verifications set expires_at = now() - interval '1 second'");
  await db.as("", "service_role");
  expect(await confirm(db, "right")).toEqual({ status: "expired" });
});

test("after the verified address is set, the username resolves to it and emails reach it", async ({ db }) => {
  await seed(db);
  await db.exec(`update auth.users set email = 'robin@example.com' where id = '${robin}'`);
  await db.as("", "service_role");
  expect((await db.query("select public.get_username_sign_in_email('robin') e")).rows[0]).toEqual({ e: "robin@example.com" });
  await db.as(admin);
  await db.query("select public.start_competition($1, true)", [competition]);
  await db.owner();
  expect((await db.query("select email from public.competition_start_email_outbox order by email")).rows)
    .toEqual([{ email: "robin@example.com" }, { email: "root@example.com" }]);
});

test("platform admins see which accounts are username accounts", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  const users = (await db.query<{ id: string; username: string | null }>("select id, username from public.get_platform_users()")).rows;
  expect(users.find((user) => user.id === robin)?.username).toBe("robin");
  expect(users.find((user) => user.id === ordinary)?.username).toBeNull();
});
