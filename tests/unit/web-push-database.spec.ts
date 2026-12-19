import { readFileSync } from "node:fs";
import { expect, test, warmUp, type TestDatabase } from "./support/fixtures";
import { pushSender } from "../../lib/web-push";

const keys = pushSender.generateVAPIDKeys();
const auth = Buffer.alloc(16, 1).toString("base64url");
const refreshedAuth = Buffer.alloc(16, 2).toString("base64url");
const admin = "00000000-0000-4000-8000-000000000001";
const member = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const group = "00000000-0000-4000-8000-000000000010";
const competition = "00000000-0000-4000-8000-000000000020";
const endpoint = "https://fcm.googleapis.com/fcm/send/first";
// The SQL scenario manages its own transaction; here it runs inside the test's.
const startNotifications = readFileSync("supabase/tests/competition_start_notifications.sql", "utf8")
  .replace(/^begin;$/m, "").replace(/^rollback;\s*$/m, "");

type Claim = { id: string; claim_token: string; event_id: string; phase: string; subscription: unknown; competition_name: string };

async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values ('${admin}','admin@example.com'),('${member}','member@example.com'),('${outsider}','other@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Private group','${admin}');
    insert into public.group_members(group_id,user_id,role) values ('${group}','${admin}','admin'),('${group}','${member}','member');
    insert into public.competitions(id,group_id,name,event_type) values ('${competition}','${group}','Private name','live');
  `);
}

/** Saves a subscription as the member, or as whoever is acting when `asMember` is false. */
async function save(db: TestDatabase, url = endpoint, key = auth, asMember = true) {
  if (asMember) await db.as(member);
  return db.query("select public.save_my_push_subscription($1,$2,$3,'fi')", [url, keys.publicKey, key]);
}

/** Moves the competition straight to a phase as the owner; the trigger queues its push. */
async function phase(db: TestDatabase, status: string) {
  await db.owner();
  await db.exec(`update public.competitions set status = '${status}' where id = '${competition}'`);
}

async function claim(db: TestDatabase) {
  await db.as(admin, "service_role");
  return (await db.query<Claim>("select * from public.claim_competition_push($1)", [competition])).rows[0];
}

async function finish(db: TestDatabase, delivery: Claim, outcome: string) {
  await db.as(admin, "service_role");
  return (await db.query<{ ok: boolean }>("select public.finish_competition_push($1,$2,$3) ok",
    [delivery.id, delivery.claim_token, outcome])).rows[0].ok;
}

async function sent(db: TestDatabase) {
  await db.as(admin, "service_role");
  return (await db.query<{ ok: boolean }>("select public.competition_push_sent($1) ok", [competition])).rows[0].ok;
}

async function claimActive(db: TestDatabase, delivery: Claim) {
  await db.as(admin, "service_role");
  return (await db.query<{ ok: boolean }>("select public.competition_push_claim_active($1,$2) ok",
    [delivery.id, delivery.claim_token])).rows[0].ok;
}

async function due(db: TestDatabase) {
  await db.owner();
  await db.exec("update public.competition_push_outbox set next_attempt_at = now() - interval '1 second'");
}

async function subscriptions(db: TestDatabase) {
  await db.owner();
  return (await db.query<{ n: number }>("select count(*)::int n from public.web_push_subscriptions")).rows[0].n;
}

test.beforeAll(async ({ database }) => {
  await warmUp(database, async (db) => {
    await seed(db);
    await save(db);
    await db.query("select public.delete_my_push_subscription($1)", ["https://fcm.googleapis.com/wp/x"]);
    await db.as(admin);
    await db.query("select public.authorize_competition_push($1)", [competition]);
    await db.query("select public.get_my_pending_competition_push($1)", [competition]);
    await db.query("select public.transition_competition($1,'submission')", [competition]);
    await db.as(admin, "service_role");
    await db.query("select * from public.pending_competition_push_dispatch()");
    const delivery = await claim(db);
    await claimActive(db, delivery);
    await finish(db, delivery, "retry");
    await sent(db);
    await db.query("select public.all_competition_push_sent()");
    await db.query("select public.process_remote_competition_deadlines()");
    await db.owner();
    await db.exec(startNotifications);
  });
});

test("members manage only their own subscriptions and cannot read the delivery queue", async ({ db }) => {
  await seed(db);
  await save(db);
  await save(db, "https://fcm.googleapis.com/wp/second", auth, false);
  await db.query("select public.delete_my_push_subscription($1)", ["https://fcm.googleapis.com/wp/second"]);
  for (const sql of ["select * from public.web_push_subscriptions", "select * from public.claim_competition_push($1)",
    "select * from public.pending_competition_push_dispatch()", "select public.authorize_competition_push($1)",
    "select public.get_my_pending_competition_push($1)"]) {
    await expect(db.query(sql, sql.includes("$1") ? [competition] : [])).rejects.toThrow();
  }
  await db.as(outsider);
  await expect(save(db, endpoint, auth, false)).rejects.toThrow("Endpoint unavailable");
  await db.query("select public.delete_my_push_subscription($1)", [endpoint]);
  expect(await subscriptions(db)).toBe(1);
});

test("a member keeps at most five subscriptions, and may refresh an existing one", async ({ db }) => {
  await seed(db);
  await db.as(member);
  for (let i = 1; i <= 5; i++) await save(db, `https://web.push.apple.com/${i}`, auth, false);
  await expect(save(db, "https://web.push.apple.com/6", auth, false)).rejects.toThrow("Subscription limit");
  await save(db, "https://web.push.apple.com/1", refreshedAuth, false);
});

test("only push-service endpoints are accepted", async ({ db }) => {
  await seed(db);
  await db.as(member);
  for (const url of ["https://evil.test/x", "https://web.push.apple.com:8443/x", "https://user@web.push.apple.com/x", "https://push.apple.com/x",
    "https://fcm.googleapis.com.evil.test/fcm/send/x", "https://fcm.googleapis.com:8443/fcm/send/x",
    "https://user@fcm.googleapis.com/wp/x", "https://fcm.googleapis.com/other/x", "https://fcm.googleapis.com/wp/"]) {
    await expect(save(db, url, auth, false)).rejects.toThrow("Invalid subscription");
  }
});

test("admins authorize, a phase change marks the push pending, and each delivery is claimed once", async ({ db }) => {
  await seed(db);
  await save(db);
  await db.as(admin);
  await db.query("select public.authorize_competition_push($1)", [competition]);
  expect((await db.query("select public.get_my_pending_competition_push($1) pending", [competition])).rows[0]).toEqual({ pending: false });
  await db.query("select public.transition_competition($1,'submission')", [competition]);
  expect((await db.query("select public.get_my_pending_competition_push($1) pending", [competition])).rows[0]).toEqual({ pending: true });
  await db.as(admin, "service_role");
  await expect(db.query("select * from public.web_push_subscriptions")).rejects.toThrow();
  expect((await db.query("select * from public.pending_competition_push_dispatch()")).rows).toEqual([{ competition_id: competition }]);
  const first = await claim(db);
  expect(first).toMatchObject({ phase: "submission", competition_name: "Private name",
    subscription: { endpoint, keys: { p256dh: keys.publicKey, auth } } });
  expect(await claim(db)).toBeUndefined();
});

test("a retry keeps the push pending until its backoff passes", async ({ db }) => {
  await seed(db);
  await save(db);
  await phase(db, "submission");
  const first = await claim(db);
  expect((await db.query("select public.finish_competition_push($1,$2,'sent') ok", [first.id, outsider])).rows[0]).toEqual({ ok: false });
  await finish(db, first, "retry");
  await db.as(admin);
  expect((await db.query("select public.get_my_pending_competition_push($1) pending", [competition])).rows[0]).toEqual({ pending: true });
  expect(await claim(db)).toBeUndefined();
  expect(await sent(db)).toBe(false);
  await due(db);
  const second = await claim(db);
  expect(second.id).toBe(first.id);
  expect(second.claim_token).not.toBe(first.claim_token);
});

test("resubscribing invalidates a lease, and the next claim carries the refreshed keys", async ({ db }) => {
  await seed(db);
  await save(db);
  await phase(db, "submission");
  const leased = await claim(db);
  await save(db);
  expect(await claimActive(db, leased)).toBe(false);
  await finish(db, leased, "skipped");
  expect(await subscriptions(db)).toBe(1);
  expect((await db.query("select finished_at is null pending from public.competition_push_outbox where id=$1",
    [leased.id])).rows[0]).toEqual({ pending: true });
  await due(db);
  const next = await claim(db);
  expect(next.event_id).toBe(leased.event_id);
  await save(db, endpoint, refreshedAuth);
  // Sent with keys that changed meanwhile: deliver again with the new ones.
  await finish(db, next, "sent");
  expect(await sent(db)).toBe(false);
  await due(db);
  expect((await claim(db)).subscription).toEqual({ endpoint, keys: { p256dh: keys.publicKey, auth: refreshedAuth } });
});

test("an expired device is removed, unless it resubscribed while the push was in flight", async ({ db }) => {
  await seed(db);
  await save(db);
  await phase(db, "submission");
  const stale = await claim(db);
  await save(db);
  await finish(db, stale, "expired");
  expect(await subscriptions(db)).toBe(1);
  await due(db);
  await finish(db, await claim(db), "expired");
  expect(await subscriptions(db)).toBe(0);
  expect(await sent(db)).toBe(true);
});

test("revoking membership drops leased and pending deliveries", async ({ db }) => {
  await seed(db);
  await save(db);
  await phase(db, "submission");
  const revoked = await claim(db);
  await db.owner();
  await db.exec(`delete from public.group_members where user_id = '${member}'`);
  expect(await claimActive(db, revoked)).toBe(false);
  expect(await claim(db)).toBeUndefined();
  expect(await sent(db)).toBe(true);
});

test("every announced phase queues a push, and a lapsed lease is claimed again", async ({ db }) => {
  await seed(db);
  await save(db);
  await phase(db, "voting");
  const voting = await claim(db);
  expect(voting).toMatchObject({ phase: "voting", competition_name: "Private name" });
  await db.owner();
  await db.exec("update public.competition_push_outbox set claimed_until = now() - interval '1 second' where finished_at is null");
  const reclaimed = await claim(db);
  expect(reclaimed.id).toBe(voting.id);
  expect(reclaimed.claim_token).not.toBe(voting.claim_token);
  await finish(db, reclaimed, "sent");
  await phase(db, "results_published");
  expect(await claim(db)).toMatchObject({ phase: "results_published", competition_name: "Private name" });
});

test("deleting a subscription cancels its pending pushes", async ({ db }) => {
  await seed(db);
  await save(db);
  await phase(db, "submission");
  await db.as(member);
  await db.query("select public.delete_my_push_subscription($1)", [endpoint]);
  expect(await claim(db)).toBeUndefined();
  expect(await sent(db)).toBe(true);
});

test("remote deadlines advance the phase and queue its push", async ({ db }) => {
  await seed(db);
  await save(db);
  await phase(db, "submission");
  await db.exec(`update public.competitions set event_type = 'remote',
    submission_deadline = now() - interval '1 minute', voting_deadline = now() + interval '1 hour'
    where id = '${competition}'`);
  await db.as(admin, "service_role");
  await db.query("select public.process_remote_competition_deadlines()");
  expect((await claim(db)).phase).toBe("voting");
  expect((await db.query("select public.all_competition_push_sent() ok")).rows[0]).toEqual({ ok: false });
});

test("withdrawn results retire their push, and reopening queues a new one", async ({ db }) => {
  await seed(db);
  await save(db);
  await phase(db, "results_published");
  const withdrawn = await claim(db);
  await phase(db, "review_pending");
  expect(await claimActive(db, withdrawn)).toBe(false);
  expect(await finish(db, withdrawn, "sent")).toBe(false);
  expect(await claim(db)).toBeUndefined();
  await phase(db, "results_published");
  const reopened = await claim(db);
  expect(reopened.event_id).not.toBe(withdrawn.event_id);
  expect(reopened.phase).toBe("results_published");
  await phase(db, "submission");
  expect((await claim(db)).phase).toBe("submission");
});

test("competition start notifications (supabase/tests/competition_start_notifications.sql)", {
  annotation: { type: "budget", description: "40ms: replays the whole SQL scenario file, 240 lines of checks" },
}, async ({ db }) => {
  await db.exec(startNotifications);
});
