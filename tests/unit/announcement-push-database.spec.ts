import { databaseTests, expect, type TestDatabase } from "./support/fixtures";
import { pushSender } from "../../lib/web-push";

const test = databaseTests();
const user = "00000000-0000-4000-8000-000000000001";
const keys = pushSender.generateVAPIDKeys();
const auth = Buffer.alloc(16, 1).toString("base64url");
const id = "2026-12-20-test-update";
type Claim = { id: string; claim_token: string; announcement_id: string; title: string; locale: string };

async function seed(db: TestDatabase, subscribed = true) {
  await db.query(`insert into auth.users(id,email) values ($1,'reader@example.com');
    ${subscribed ? `insert into public.web_push_subscriptions(user_id,endpoint,p256dh,auth,locale)
      values ($1,'https://fcm.googleapis.com/wp/reader',$2,$3,'fi')` : ""}`, [user, keys.publicKey, auth]);
  await db.as(user, "service_role");
}

async function subscribe(db: TestDatabase, endpoint = "https://fcm.googleapis.com/wp/reader") {
  await db.as(user);
  await db.query("select public.save_my_push_subscription($1,$2,$3,'fi')", [endpoint, keys.publicKey, auth]);
}

async function publish(db: TestDatabase, notify = true) {
  return (await db.query<{ fresh: boolean }>("select public.publish_app_announcement($1,$2,'New feature','Uusi toiminto') fresh",
    [id, notify])).rows[0].fresh;
}

async function claim(db: TestDatabase) {
  return (await db.query<Claim>("select * from public.claim_announcement_push()")).rows[0];
}

test("publication snapshots subscribers once and delivers in the subscriber's language", async ({ db }) => {
  await seed(db);
  expect(await publish(db)).toBe(true);
  expect(await publish(db)).toBe(false);
  const row = await claim(db);
  expect(row).toMatchObject({ announcement_id: id, title: "Uusi toiminto", locale: "fi" });
  expect(await claim(db)).toBeUndefined();
  const ack = await db.query<{ ok: boolean }>("select public.finish_announcement_push($1,$2,'sent') ok", [row.id, row.claim_token]);
  expect(ack.rows[0].ok).toBe(true);
  expect((await db.query("select public.all_announcement_push_sent() ok")).rows[0].ok).toBe(true);
});

test("new subscribers receive no historic pushes", async ({ db }) => {
  await seed(db, false);
  await publish(db);
  await subscribe(db);
  await db.as(user, "service_role");
  await publish(db);
  expect(await claim(db)).toBeUndefined();
});

test("ordinary notes never queue pushes, even if notify is changed on a later publication", async ({ db }) => {
  await seed(db);
  expect(await publish(db, false)).toBe(true);
  expect(await publish(db, true)).toBe(false);
  expect(await claim(db)).toBeUndefined();
});

test("regular users cannot publish announcements or access device delivery data", async ({ db }) => {
  await seed(db, false);
  await db.as(user);
  for (const sql of ["select public.publish_app_announcement('2026-12-20-test',true,'Title','Otsikko')",
    "select * from public.claim_announcement_push()", "select * from public.announcement_push_outbox",
    "select * from public.app_announcements"]) {
    await expect(db.query(sql)).rejects.toThrow();
  }
});

test("a stale claim cannot delete a refreshed subscription and retries with a new lease", async ({ db }) => {
  await seed(db);
  await publish(db);
  const row = await claim(db);
  await subscribe(db);
  await db.as(user, "service_role");
  expect((await db.query("select public.announcement_push_claim_active($1,$2) ok", [row.id, row.claim_token])).rows[0].ok).toBe(false);
  await db.query("select public.finish_announcement_push($1,$2,'expired')", [row.id, row.claim_token]);
  await db.owner();
  expect((await db.query("select count(*)::int n from public.web_push_subscriptions")).rows[0].n).toBe(1);
  await db.exec("update public.announcement_push_outbox set next_attempt_at = now() - interval '1 second'");
  await db.as(user, "service_role");
  const retry = await claim(db);
  expect(retry.id).toBe(row.id);
  expect(retry.claim_token).not.toBe(row.claim_token);
});

test("expired endpoints are pruned and invalid acknowledgments cannot finish a delivery", async ({ db }) => {
  await seed(db);
  await publish(db);
  const row = await claim(db);
  await expect(db.query("select public.finish_announcement_push($1,$2,'unknown')", [row.id, row.claim_token])).rejects.toThrow("Invalid outcome");
  expect((await db.query("select public.finish_announcement_push($1,$2,'sent') ok", [row.id, user])).rows[0].ok).toBe(false);
  await db.query("select public.finish_announcement_push($1,$2,'expired')", [row.id, row.claim_token]);
  expect((await db.query("select public.all_announcement_push_sent() ok")).rows[0].ok).toBe(true);
});

test("outbox indexes serve subscription cascades and the claim order without a sort", async ({ db }) => {
  const indexes = await db.query<{ indexdef: string }>(`select indexdef from pg_indexes
    where schemaname = 'public' and tablename = 'announcement_push_outbox' order by indexname`);
  const defs = indexes.rows.map((row) => row.indexdef);
  expect(defs).toContainEqual(expect.stringMatching(/\(subscription_id\)$/));
  expect(defs).toContainEqual(expect.stringMatching(/announcement_push_pending_idx .*\(next_attempt_at, id\) WHERE \(finished_at IS NULL\)$/));
  // On a tiny table the planner prefers a full scan, so rule those out.
  await db.query("set local enable_seqscan = off; set local enable_bitmapscan = off");
  const plan = (await db.query<{ "QUERY PLAN": string }>(`explain select id from public.announcement_push_outbox
    where finished_at is null and next_attempt_at <= clock_timestamp()
      and (claimed_until is null or claimed_until < clock_timestamp())
    order by next_attempt_at, id limit 1`)).rows.map((row) => row["QUERY PLAN"]).join("\n");
  expect(plan).toContain("announcement_push_pending_idx");
  expect(plan).not.toMatch(/Sort/);
});
