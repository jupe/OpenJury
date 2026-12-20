import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const platformAdmin = "00000000-0000-4000-8000-000000000001";
const lead = "00000000-0000-4000-8000-000000000002";
const newbie = "00000000-0000-4000-8000-000000000003";
const group = "00000000-0000-4000-8000-000000000010";
const entries = "00000000-0000-4000-8000-000000000020";
const voting = "00000000-0000-4000-8000-000000000021";
// A fixed, valid P-256 public key and auth secret: generating keys per test is slow.
const p256dh = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const authSecret = Buffer.alloc(16, 1).toString("base64url");

type Competition = { id: string; status: string; deadline?: string };

/**
 * A group led by `lead` with the given competitions, and a newcomer (not yet a
 * member) with `devices` push subscriptions in Finnish.
 */
async function seed(db: TestDatabase, competitions: Competition[], devices = 2) {
  await db.exec(`
    insert into auth.users(id,email) values ('${platformAdmin}','root@example.com'),
      ('${lead}','lead@example.com'),('${newbie}','newbie@example.com');
    insert into public.platform_admins values ('root@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Baking club','${lead}');
    insert into public.group_members values ('${group}','${lead}','admin');
  `);
  for (const [index, competition] of competitions.entries()) {
    const column = competition.status === "voting" ? "voting_deadline" : "submission_deadline";
    await db.query(`insert into public.competitions(id,group_id,name,event_type,status,${column}) values ($1,$2,$3,'remote',$4,$5)`,
      [competition.id, group, `Contest ${index + 1}`, competition.status, competition.deadline ?? null]);
  }
  await db.as(newbie);
  for (let device = 0; device < devices; device++) {
    await db.query("select public.save_my_push_subscription($1,$2,$3,'fi')",
      [`https://fcm.googleapis.com/fcm/send/newbie-${device}`, p256dh, authSecret]);
  }
  await db.owner();
}

async function joinByLink(db: TestDatabase) {
  await db.as(lead);
  const token = (await db.query<{ t: string }>("select public.create_group_invite($1) t", [group])).rows[0].t;
  await db.as(newbie);
  await db.query("select * from public.use_group_invite($1)", [token]);
}

async function outbox(db: TestDatabase) {
  await db.owner();
  return (await db.query<{ kind: string; delayed: boolean; finished: boolean }>(`select kind,
    next_attempt_at > clock_timestamp() delayed, finished_at is not null finished
    from public.membership_push_outbox order by kind, subscription_id`)).rows;
}

/** The dispatcher's view once the delivery delay has passed. */
async function claim(db: TestDatabase) {
  await db.owner();
  await db.exec("update public.membership_push_outbox set next_attempt_at = clock_timestamp() - interval '1 second'");
  await db.as("", "service_role");
  return (await db.query("select kind, locale, group_name, open_count, competition_id, competition_name, competition_status "
    + "from public.claim_membership_push()")).rows[0];
}

test("joining while a competition is open queues one delayed push per device", async ({ db }) => {
  await seed(db, [{ id: entries, status: "submission" }]);
  await joinByLink(db);
  expect(await outbox(db)).toEqual([
    { kind: "competitions_open", delayed: true, finished: false },
    { kind: "competitions_open", delayed: true, finished: false },
  ]);
  // Nothing is delivered before the delay, so someone joining in the app is not pinged at once.
  await db.as("", "service_role");
  expect((await db.query("select * from public.claim_membership_push()")).rows).toEqual([]);
  // Leaving the group meanwhile retires it.
  await db.owner();
  await db.exec(`delete from public.group_members where user_id = '${newbie}'`);
  expect(await claim(db)).toBeUndefined();
});

test("nothing is queued without a joinable competition or a device", async ({ db }) => {
  await seed(db, [
    { id: entries, status: "submission", deadline: "2000-01-01T00:00:00Z" },
    { id: voting, status: "review_pending" },
  ]);
  await joinByLink(db);
  expect(await outbox(db)).toEqual([]);
  await db.exec(`delete from public.group_members where user_id = '${newbie}';
    delete from public.web_push_subscriptions where user_id = '${newbie}';
    update public.competitions set status = 'voting', voting_deadline = null where id = '${voting}'`);
  await joinByLink(db);
  expect(await outbox(db)).toEqual([]);
  // A platform admin taking the group over to manage it is not invited to take part.
  await db.as(platformAdmin);
  await db.query("select public.save_my_push_subscription($1,$2,$3,'en')", ["https://fcm.googleapis.com/fcm/send/root", p256dh, authSecret]);
  await db.query("select public.platform_admin_join_group($1)", [group]);
  expect(await outbox(db)).toEqual([]);
});

test("the push names the one competition still open, and offers the audience during voting", async ({ db }) => {
  await seed(db, [{ id: voting, status: "voting" }], 1);
  await joinByLink(db);
  expect(await claim(db)).toEqual({ kind: "competitions_open", locale: "fi", group_name: "Baking club",
    open_count: 1, competition_id: voting, competition_name: "Contest 1", competition_status: "voting" });
});

test("joining every open competition retires the push, and joining one narrows it", async ({ db }) => {
  await seed(db, [{ id: entries, status: "submission" }, { id: voting, status: "voting" }], 1);
  await joinByLink(db);
  await db.as(newbie);
  await db.query("select public.join_competition($1,'audience')", [voting]);
  // One is still open, so the push now names only that one.
  expect(await claim(db)).toMatchObject({ open_count: 1, competition_id: entries, competition_status: "submission" });
  await db.owner();
  await db.exec("update public.membership_push_outbox set claim_token = null, claimed_until = null");
  await db.as(newbie);
  await db.query("select public.join_competition($1,'participant')", [entries]);
  expect(await claim(db)).toBeUndefined();
  expect(await outbox(db)).toEqual([{ kind: "competitions_open", delayed: false, finished: true }]);
});

test("approved requests and accepted email invitations are ways in too", async ({ db }) => {
  await seed(db, [{ id: entries, status: "submission" }], 1);
  await db.as(lead);
  const token = (await db.query<{ t: string }>("select public.create_group_invite($1, null, true) t", [group])).rows[0].t;
  await db.as(newbie);
  expect((await db.query("select status from public.use_group_invite($1)", [token])).rows).toEqual([{ status: "pending" }]);
  expect(await outbox(db)).toEqual([]);
  await db.as(lead);
  await db.query("select public.approve_group_join_request($1,$2)", [group, newbie]);
  expect((await outbox(db)).map((row) => row.kind)).toEqual(["competitions_open"]);

  await db.exec(`delete from public.group_members where user_id = '${newbie}'; delete from public.membership_push_outbox`);
  await db.as(lead);
  await db.query("select public.invite_group_member_by_email($1,$2)", [group, "newbie@example.com"]);
  await db.as(newbie);
  await db.query("select public.accept_my_group_invitation($1)", [group]);
  // The answered invitation is retired at the next claim; the open competition is what is left to say.
  expect(await claim(db)).toMatchObject({ kind: "competitions_open", open_count: 1, competition_id: entries });
});

test("signing up after an invitation and registering through a link are ways in too", async ({ db }) => {
  await seed(db, [{ id: entries, status: "submission" }], 1);
  const robin = "00000000-0000-4000-8000-000000000004";
  await db.as(lead);
  await db.query("select public.invite_group_member_by_email($1,$2)", [group, "fresh@example.com"]);
  const token = (await db.query<{ t: string }>("select public.create_group_invite($1) t", [group])).rows[0].t;
  // The invited address signs up: it joins automatically.
  await db.owner();
  await db.exec(`insert into auth.users(id,email,email_confirmed_at) values ('${robin}','robin@users.openjury.invalid',null);
    update auth.users set email = 'fresh@example.com', email_confirmed_at = clock_timestamp() + interval '1 second' where id = '${newbie}'`);
  await db.as(newbie);
  expect((await db.query<{ n: number }>("select public.claim_group_invites() n")).rows[0].n).toBe(1);
  // A username account created from an invite link.
  await db.as("", "service_role");
  await db.query("select * from public.register_invited_account($1,$2,'robin')", [token, robin]);
  // Robin has no device yet, so only the newcomer's push is queued.
  expect((await outbox(db)).map((row) => row.kind)).toEqual(["competitions_open"]);
  await db.owner();
  expect((await db.query("select count(*)::int n from public.group_members where user_id = $1", [robin])).rows[0]).toEqual({ n: 1 });
});

test("a platform admin's addition sends one push that also names the open competition", async ({ db }) => {
  await seed(db, [{ id: entries, status: "submission" }], 1);
  await db.as(platformAdmin);
  await db.query("select public.platform_admin_add_group_member($1,$2)", [group, newbie]);
  expect((await outbox(db)).map((row) => row.kind)).toEqual(["added"]);
  expect(await claim(db)).toMatchObject({ kind: "added", open_count: 1, competition_id: entries });
});

test("only the server reads what a newcomer may still join", async ({ db }) => {
  await seed(db, [{ id: entries, status: "submission" }], 0);
  await db.as(newbie);
  await expect(db.query("select * from public.joinable_competitions($1,$2)", [newbie, group])).rejects.toThrow();
});
