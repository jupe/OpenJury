import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [admin, unjoined, idle, done, audience] = [1, 2, 3, 4, 5].map(uuid);
const group = uuid(10);
const competition = uuid(20);
const entry = uuid(40);
// A fixed, valid P-256 public key and auth secret: generating keys per test is slow.
const p256dh = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const authSecret = Buffer.alloc(16, 1).toString("base64url");

/**
 * An admin and four members: one without a role, a participant without an
 * entry, a participant with one, and someone in the audience. Members in
 * `devices` have a push subscription.
 */
async function seed(db: TestDatabase, status: "submission" | "voting", devices: string[] = []) {
  await db.exec(`
    insert into auth.users(id,email,email_confirmed_at) values
      ('${admin}','admin@example.com',now()),('${unjoined}','unjoined@example.com',now()),
      ('${idle}','idle@example.com',now()),('${done}','done@example.com',now()),('${audience}','audience@example.com',now());
    insert into public.groups(id,name,created_by) values ('${group}','Baking club','${admin}');
    insert into public.group_members(group_id,user_id,role) values ('${group}','${admin}','admin'),
      ('${group}','${unjoined}','member'),('${group}','${idle}','member'),('${group}','${done}','member'),('${group}','${audience}','member');
    insert into public.competitions(id,group_id,name,event_type,status) values ('${competition}','${group}','Bake-off','live','${status}');
    insert into public.competition_participants(competition_id,user_id,role) values
      ('${competition}','${idle}','participant'),('${competition}','${done}','participant'),('${competition}','${audience}','audience');
    insert into public.categories(id,competition_id,name) values ('${uuid(30)}','${competition}','Taste'),('${uuid(31)}','${competition}','Looks');
    insert into public.entries(id,competition_id,creator_id,title) values ('${entry}','${competition}','${done}','Cake');
    insert into public.web_push_subscriptions(user_id,endpoint,p256dh,auth,locale)
      select id, 'https://fcm.googleapis.com/wp/' || id, '${p256dh}', '${authSecret}', 'fi'
      from auth.users where id = any('{${devices.join(",")}}'::uuid[]);
  `);
}

type Status = { phase: string | null; push_count: number; email_count: number; unreachable_count: number; next_allowed_at: Date | null; pending: boolean };

async function status(db: TestDatabase, push = true, email = true) {
  await db.as(admin);
  return (await db.query<Status>("select * from public.get_competition_reminder_status($1,$2,$3)", [competition, push, email])).rows[0];
}

async function queue(db: TestDatabase, phase: string, actor = admin) {
  await db.as(actor);
  return (await db.query<Status>("select * from public.queue_competition_reminder($1,$2,true,true)", [competition, phase])).rows[0];
}

/** Who is reminded in the current phase. */
async function recipients(db: TestDatabase) {
  await db.owner();
  return (await db.query<{ user_id: string }>("select user_id from public.competition_reminder_recipients($1,$2) order by 1",
    [competition, admin])).rows.map((row) => row.user_id);
}

async function claimEmail(db: TestDatabase) {
  await db.as("", "service_role");
  return (await db.query<{ id: string; claim_token: string; email: string }>("select * from public.claim_competition_reminder_email()")).rows[0];
}

async function claimPush(db: TestDatabase) {
  await db.as("", "service_role");
  return (await db.query<{ id: string; claim_token: string; kind: string }>("select * from public.claim_competition_push($1)", [competition])).rows[0];
}

test("submissions: members without a role and participants without an entry are reminded", async ({ db }) => {
  await seed(db, "submission");
  expect(await recipients(db)).toEqual([unjoined, idle]);
});

test("voting: members who may still join and unfinished voters are reminded", async ({ db }) => {
  await seed(db, "voting");
  // One category scored is an unfinished ballot.
  await db.exec(`insert into public.votes(entry_id,voter_id,category_id,score) values ('${entry}','${audience}','${uuid(30)}',3)`);
  expect(await recipients(db)).toEqual([unjoined, audience]);
  await db.exec(`insert into public.votes(entry_id,voter_id,category_id,score) values ('${entry}','${audience}','${uuid(31)}',3)`);
  expect(await recipients(db)).toEqual([unjoined]);
});

test("voting: participants are reminded only when they may vote, and never about their own entry", async ({ db }) => {
  await seed(db, "voting");
  await db.exec(`update public.competitions set allow_participant_voting = true where id = '${competition}'`);
  expect(await recipients(db)).toEqual([unjoined, idle, audience]);
});

test("everyone gets one channel: push, else a confirmed email, else none", async ({ db }) => {
  await seed(db, "submission", [unjoined]);
  expect(await status(db)).toEqual({ phase: "submission", push_count: 1, email_count: 1, unreachable_count: 0, next_allowed_at: null, pending: false });
  // Without push on the server everyone is emailed.
  expect(await status(db, false)).toMatchObject({ push_count: 0, email_count: 2 });
  await db.owner();
  await db.exec(`update auth.users set email_confirmed_at = null where id = '${idle}'`);
  expect(await status(db)).toMatchObject({ push_count: 1, email_count: 0, unreachable_count: 1 });
});

test("username accounts are never emailed", async ({ db }) => {
  await seed(db, "submission");
  await db.exec(`update auth.users set email = 'idle@' || public.username_email_domain() where id = '${idle}'`);
  expect(await status(db)).toMatchObject({ email_count: 1, unreachable_count: 1 });
});

test("only group admins see the counts or send", async ({ db }) => {
  await seed(db, "submission");
  await expect(queue(db, "submission", unjoined)).rejects.toThrow("administrator access required");
  await expect(db.query("select * from public.get_competition_reminder_status($1,true,true)", [competition]))
    .rejects.toThrow("administrator access required");
  await expect(db.query("select * from public.competition_reminder_recipients($1,null)", [competition])).rejects.toThrow("permission denied");
  await expect(db.query("select * from public.competition_reminder_email_outbox")).rejects.toThrow("permission denied");
  await expect(db.query("select * from public.claim_competition_reminder_email()")).rejects.toThrow("permission denied");
});

test("a reminder queues one message per person and allows the next after a day", async ({ db }) => {
  await seed(db, "submission", [unjoined]);
  const sent = await queue(db, "submission");
  expect(sent).toMatchObject({ push_count: 1, email_count: 1, pending: true });
  expect(sent.next_allowed_at!.getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
  await expect(queue(db, "submission")).rejects.toMatchObject({ code: "54000" });
  await db.owner();
  await db.exec("update public.competition_push_events set created_at = created_at - interval '25 hours'");
  expect(await queue(db, "submission")).toMatchObject({ push_count: 1, email_count: 1 });
  // The undelivered messages of the first one give way.
  await db.owner();
  expect((await db.query("select count(*)::int n from public.competition_reminder_email_outbox where finished_at is null")).rows).toEqual([{ n: 1 }]);
});

test("another phase, a passed deadline or nobody to reach refuses the reminder", async ({ db }) => {
  await seed(db, "submission");
  await expect(queue(db, "voting")).rejects.toMatchObject({ code: "55000" });
  await db.owner();
  await db.exec(`update public.competitions set submission_deadline = now() - interval '1 minute' where id = '${competition}'`);
  expect(await status(db)).toMatchObject({ phase: null, email_count: 0 });
  await expect(queue(db, "submission")).rejects.toMatchObject({ code: "55000" });
  await db.owner();
  await db.exec(`update public.competitions set submission_deadline = null where id = '${competition}';
    update auth.users set email_confirmed_at = null`);
  await expect(queue(db, "submission")).rejects.toMatchObject({ code: "22023" });
});

test("the email claim names the competition in the group's language and is leased", async ({ db }) => {
  await seed(db, "submission", [unjoined]);
  await queue(db, "submission");
  const claimed = await claimEmail(db);
  expect(claimed).toMatchObject({ email: "idle@example.com", competition_id: competition, competition_name: "Bake-off",
    group_name: "Baking club", locale: "fi", phase: "submission" });
  expect(await claimEmail(db)).toBeUndefined();
  const finish = "select public.finish_competition_reminder_email($1,$2,$3) ok";
  expect((await db.query(finish, [claimed.id, uuid(99), "sent"])).rows).toEqual([{ ok: false }]);
  // A failed attempt waits before the next one.
  expect((await db.query(finish, [claimed.id, claimed.claim_token, "retry"])).rows).toEqual([{ ok: true }]);
  expect(await claimEmail(db)).toBeUndefined();
  expect((await db.query("select public.competition_reminder_emails_sent() ok")).rows).toEqual([{ ok: false }]);
});

test("someone who submits before delivery gets neither the email nor the push", async ({ db }) => {
  await seed(db, "submission", [unjoined]);
  await queue(db, "submission");
  await db.owner();
  await db.exec(`insert into public.entries(competition_id,creator_id,title) values ('${competition}','${idle}','Pie');
    insert into public.competition_participants(competition_id,user_id,role) values ('${competition}','${unjoined}','audience')`);
  expect(await claimEmail(db)).toBeUndefined();
  expect(await claimPush(db)).toBeUndefined();
  expect(await status(db)).toMatchObject({ pending: false });
});

test("a claimed push is dropped if its recipient joins just before sending", async ({ db }) => {
  await seed(db, "submission", [unjoined]);
  await queue(db, "submission");
  const claimed = await claimPush(db);
  expect(claimed.kind).toBe("reminder");
  const active = "select public.competition_push_claim_active($1,$2) ok";
  expect((await db.query(active, [claimed.id, claimed.claim_token])).rows).toEqual([{ ok: true }]);
  await db.owner();
  await db.exec(`insert into public.competition_participants(competition_id,user_id,role) values ('${competition}','${unjoined}','audience')`);
  expect((await db.query(active, [claimed.id, claimed.claim_token])).rows).toEqual([{ ok: false }]);
});

test("a dead device turns the reminder into an email", async ({ db }) => {
  await seed(db, "submission", [unjoined, idle]);
  await queue(db, "submission");
  expect(await claimEmail(db)).toBeUndefined();
  const claimed = await claimPush(db);
  await db.query("select public.finish_competition_push($1,$2,'expired')", [claimed.id, claimed.claim_token]);
  expect(await claimEmail(db)).toMatchObject({ phase: "submission" });
  expect(await claimEmail(db)).toBeUndefined();
});

test("a phase change retires reminder emails for good", async ({ db }) => {
  await seed(db, "submission");
  await queue(db, "submission");
  await db.owner();
  await db.exec(`update public.competitions set status = 'voting' where id = '${competition}';
    update public.competitions set status = 'submission' where id = '${competition}'`);
  expect(await claimEmail(db)).toBeUndefined();
});
