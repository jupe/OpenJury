import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const platformAdmin = "00000000-0000-4000-8000-000000000001";
const lead = "00000000-0000-4000-8000-000000000002";
const registered = "00000000-0000-4000-8000-000000000003";
const newcomer = "00000000-0000-4000-8000-000000000004";
const club = "00000000-0000-4000-8000-000000000010";
const choir = "00000000-0000-4000-8000-000000000011";
// A fixed, valid P-256 public key and auth secret: generating keys per test is slow.
const p256dh = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const authSecret = Buffer.alloc(16, 1).toString("base64url");

/** Seeds two groups led by `lead`, a registered account with a Finnish push subscription, and a platform admin. */
async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
      ('${platformAdmin}','root@example.com',now(),'{}'),
      ('${lead}','lead@example.com',now(),'{"display_name":"Lee Lead"}'),
      ('${registered}','robin@example.com',now() - interval '1 day','{}');
    insert into public.platform_admins values ('root@example.com');
    insert into public.groups(id,name,created_by) values ('${club}','Club','${lead}'),('${choir}','Choir','${lead}');
    insert into public.group_members values ('${club}','${lead}','admin'),('${choir}','${lead}','admin');
  `);
  await db.as(registered);
  await db.query("select public.save_my_push_subscription($1,$2,$3,'fi')",
    ["https://fcm.googleapis.com/fcm/send/robin", p256dh, authSecret]);
}

async function inviteRobin(db: TestDatabase) {
  await db.as(lead);
  await db.query("select public.invite_group_member_by_email($1,$2)", [club, "Robin@example.com"]);
  await db.query("select public.invite_group_member_by_email($1,$2)", [club, "robin@example.com"]);
  await db.query("select public.invite_group_member_by_email($1,$2)", [choir, "robin@example.com"]);
}

async function outbox(db: TestDatabase) {
  await db.owner();
  return (await db.query<{ kind: string; group_id: string; finished: boolean }>(
    "select kind, group_id, finished_at is not null finished from public.membership_push_outbox order by created_at, kind, group_id")).rows;
}

test("inviting a registered address queues one push per group, and resending the email does not", async ({ db }) => {
  await seed(db);
  await inviteRobin(db);
  await db.query("select public.invite_group_member_by_email($1,$2)", [club, "newcomer@example.com"]);
  expect(await outbox(db)).toEqual([
    // club and choir ids sort in that order; both rows share one transaction time.
    { kind: "invited", group_id: club, finished: false }, { kind: "invited", group_id: choir, finished: false },
  ]);
});

test("the dispatcher claims localized membership work with the group's name", async ({ db }) => {
  await seed(db);
  await inviteRobin(db);
  await db.as("", "service_role");
  const first = (await db.query<{ id: string; claim_token: string }>("select * from public.claim_membership_push()")).rows[0];
  // Both invitations share one transaction time, so either may come first.
  expect(first).toMatchObject({ kind: "invited", locale: "fi", group_name: expect.stringMatching(/^(Club|Choir)$/) });
  expect((await db.query("select public.membership_push_claim_active($1,$2) a", [first.id, first.claim_token])).rows[0]).toEqual({ a: true });
  expect((await db.query("select public.finish_membership_push($1,$2,'sent') f", [first.id, first.claim_token])).rows[0]).toEqual({ f: true });
  expect((await db.query("select public.membership_push_claim_active($1,$2) a", [first.id, first.claim_token])).rows[0]).toEqual({ a: false });
});

test("registered accounts answer invitations on the dashboard, and declined pushes are retired", async ({ db }) => {
  await seed(db);
  await inviteRobin(db);
  await db.as(registered);
  expect((await db.query<{ n: number }>("select public.claim_group_invites() n")).rows[0].n).toBe(0);
  expect((await db.query("select group_name, invited_by_name from public.get_my_group_invitations() order by group_name")).rows).toEqual([
    { group_name: "Choir", invited_by_name: "Lee Lead" }, { group_name: "Club", invited_by_name: "Lee Lead" },
  ]);
  await db.query("select public.decline_my_group_invitation($1)", [choir]);
  await db.query("select public.accept_my_group_invitation($1)", [club]);
  await expect(db.query("select public.accept_my_group_invitation($1)", [choir])).rejects.toThrow("no longer available");
  expect((await db.query("select * from public.get_my_group_invitations()")).rows).toEqual([]);
  // Neither answered invitation is delivered any more.
  await db.as("", "service_role");
  expect((await db.query("select * from public.claim_membership_push()")).rows).toEqual([]);
  expect((await db.query("select public.all_membership_push_sent() s")).rows[0]).toEqual({ s: true });
});

test("someone who signs up after being invited joins automatically", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  await db.query("select public.invite_group_member_by_email($1,$2)", [club, "newcomer@example.com"]);
  await db.owner();
  await db.exec(`insert into auth.users(id,email,email_confirmed_at) values ('${newcomer}','newcomer@example.com',now() + interval '1 second')`);
  await db.as(newcomer);
  expect((await db.query<{ n: number }>("select public.claim_group_invites() n")).rows[0].n).toBe(1);
});

test("a platform admin's direct addition notifies only the added person, and only the server reads the queue", async ({ db }) => {
  await seed(db);
  await db.as(platformAdmin);
  await db.query("select public.platform_admin_add_group_member($1,$2)", [choir, registered]);
  await db.query("select public.platform_admin_add_group_member($1,$2)", [choir, platformAdmin]);
  expect(await outbox(db)).toEqual([{ kind: "added", group_id: choir, finished: false }]);
  await db.as("", "service_role");
  expect((await db.query("select * from public.claim_membership_push()")).rows[0]).toMatchObject({ kind: "added", group_name: "Choir" });
  await db.as(registered);
  await expect(db.query("select * from public.membership_push_outbox")).rejects.toThrow();
  await expect(db.query("select * from public.claim_membership_push()")).rejects.toThrow();
});
