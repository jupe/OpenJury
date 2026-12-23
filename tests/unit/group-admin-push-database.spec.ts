import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const lead = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
const kai = "00000000-0000-4000-8000-000000000003";
const robin = "00000000-0000-4000-8000-000000000004";
const newbie = "00000000-0000-4000-8000-000000000005";
const group = "00000000-0000-4000-8000-000000000010";
const contest = "00000000-0000-4000-8000-000000000020";
const category = "00000000-0000-4000-8000-000000000030";
// A fixed, valid P-256 public key and auth secret: generating keys per test is slow.
const p256dh = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const authSecret = Buffer.alloc(16, 1).toString("base64url");

/**
 * Two admins and two members, each with one device, and a competition. Kai and
 * Robin take part and vote; in voting both have an entry (numbers 1 and 2).
 */
async function seed(db: TestDatabase, status = "submission") {
  await db.exec(`
    insert into auth.users(id,email) values ('${lead}','lead@example.com'),('${second}','second@example.com'),
      ('${kai}','kai@example.com'),('${robin}','robin@example.com'),('${newbie}','newbie@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Baking club','${lead}');
    insert into public.group_members values ('${group}','${lead}','admin'),('${group}','${second}','admin'),
      ('${group}','${kai}','member'),('${group}','${robin}','member');
    insert into public.competitions(id,group_id,name,event_type,status,allow_participant_voting,submission_type)
      values ('${contest}','${group}','Cake','live','${status}',true,'text');
    insert into public.categories(id,competition_id,name,max_score) values ('${category}','${contest}','Taste',5);
    insert into public.competition_participants(competition_id,user_id,role) values
      ('${contest}','${kai}','participant'),('${contest}','${robin}','participant'),('${contest}','${second}','audience');
    ${status === "submission" ? "" : `insert into public.entries(competition_id,creator_id,title,random_number) values
      ('${contest}','${kai}','A',1),('${contest}','${robin}','B',2);`}
    insert into public.web_push_subscriptions(user_id,endpoint,p256dh,auth,locale)
      select id, 'https://fcm.googleapis.com/fcm/send/' || id, '${p256dh}', '${authSecret}', 'fi' from auth.users;
    delete from public.group_admin_push_queue;
  `);
}

/** Who has what waiting: "lead vote 1". */
async function waiting(db: TestDatabase) {
  await db.owner();
  return (await db.query<{ line: string }>(`select split_part(account.email, '@', 1) || ' ' || queue.kind || ' ' || queue.event_count line
    from public.group_admin_push_queue queue join public.web_push_subscriptions subscription on subscription.id = queue.subscription_id
    join auth.users account on account.id = subscription.user_id where queue.event_count > 0 order by 1`)).rows.map((row) => row.line);
}

type Claim = { id: string; claim_token: string; [key: string]: unknown };

/** The dispatcher's next claim once the collecting delay has passed. */
async function claim(db: TestDatabase) {
  await db.owner();
  await db.exec("update public.group_admin_push_queue set next_attempt_at = clock_timestamp() - interval '1 second' where claim_token is null");
  await db.as("", "service_role");
  return (await db.query<Claim>("select * from public.claim_group_admin_push()")).rows[0];
}

async function finish(db: TestDatabase, row: Claim, outcome: string) {
  await db.as("", "service_role");
  return (await db.query<{ done: boolean }>("select public.finish_group_admin_push($1,$2,$3) done", [row.id, row.claim_token, outcome])).rows[0].done;
}

async function optOut(db: TestDatabase, user: string) {
  await db.as(user);
  await db.query("select public.set_my_group_admin_push($1,false)", [group]);
}

const vote = (db: TestDatabase, entry: number, score: number) =>
  db.query("select public.save_ballot($1,$2,$3)", [contest, entry, JSON.stringify([{ category_id: category, score }])]);

test("a member who joins by link is news to every admin, with the group's size", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  const token = (await db.query<{ t: string }>("select public.create_group_invite($1) t", [group])).rows[0].t;
  await db.as(newbie);
  await db.query("select * from public.use_group_invite($1)", [token]);
  expect(await waiting(db)).toEqual(["lead member 1", "second member 1"]);
  // Collected for a moment first, so nothing is due yet.
  await db.as("", "service_role");
  expect((await db.query("select * from public.claim_group_admin_push()")).rows).toEqual([]);
  expect((await db.query("select public.all_group_admin_push_sent() done")).rows).toEqual([{ done: true }]);
  expect(await claim(db)).toMatchObject({ kind: "member", locale: "fi", group_name: "Baking club",
    competition_id: null, event_count: 1, total_count: 5 });
});

test("an approval link's join request is news to every admin", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  const token = (await db.query<{ t: string }>("select public.create_group_invite($1, null, true) t", [group])).rows[0].t;
  await db.as(newbie);
  await db.query("select * from public.use_group_invite($1)", [token]);
  expect(await waiting(db)).toEqual(["lead join_request 1", "second join_request 1"]);
  expect(await claim(db)).toMatchObject({ kind: "join_request", total_count: 1 });
});

test("approving a request retires it, and tells only the other admin of the new member", async ({ db }) => {
  await seed(db);
  await db.exec(`insert into public.group_join_requests(group_id,user_id) values ('${group}','${newbie}')`);
  await db.as(lead);
  await db.query("select public.approve_group_join_request($1,$2)", [group, newbie]);
  expect(await claim(db)).toMatchObject({ kind: "member", event_count: 1 });
  expect(await claim(db)).toBeUndefined();
});

test("only the first save of an entry is news", async ({ db }) => {
  await seed(db);
  await db.as(kai);
  const id = (await db.query<{ id: string }>("select public.save_text_submission($1,null,'A','Text') id", [contest])).rows[0].id;
  await db.query("select public.save_text_submission($1,$2,'A','Better text')", [contest, id]);
  expect(await waiting(db)).toEqual(["lead entry 1", "second entry 1"]);
  expect(await claim(db)).toMatchObject({ kind: "entry", competition_id: contest, competition_name: "Cake",
    event_count: 1, done_count: 1, total_count: 2 });
});

test("a finished ballot is news, a partial one or a changed score is not", async ({ db }) => {
  await seed(db, "voting");
  // An admin in the audience has two entries to score, and is not told about their own vote.
  await db.as(second);
  await vote(db, 1, 3);
  expect(await waiting(db)).toEqual([]);
  await db.as(second);
  await vote(db, 2, 4);
  await vote(db, 2, 5);
  expect(await waiting(db)).toEqual(["lead vote 1"]);
  expect(await claim(db)).toMatchObject({ kind: "vote", event_count: 1, done_count: 1, total_count: 3 });
});

test("a burst becomes one notification, and votes during its delivery the next one", async ({ db }) => {
  await seed(db, "voting");
  await db.exec(`delete from public.web_push_subscriptions where user_id <> '${lead}'`);
  await db.exec(`insert into public.votes(entry_id,voter_id,category_id,score)
    select id, '${kai}', '${category}', 4 from public.entries where random_number = 2;
    insert into public.votes(entry_id,voter_id,category_id,score) select id, '${second}', '${category}', 4 from public.entries`);
  const first = await claim(db);
  expect(first).toMatchObject({ kind: "vote", event_count: 2, done_count: 2, total_count: 3 });
  await db.as(robin);
  await vote(db, 1, 4);
  // Leased, so nobody else can take it meanwhile.
  expect(await claim(db)).toBeUndefined();
  expect(await finish(db, first, "sent")).toBe(true);
  expect(await claim(db)).toMatchObject({ id: first.id, event_count: 1, done_count: 3 });
});

test("only status changes without an automatic push are news, and late votes give way", async ({ db }) => {
  await seed(db, "voting");
  await db.as(kai);
  await vote(db, 2, 4);
  await db.as(second);
  await db.query("select public.transition_competition($1,'review_pending')", [contest]);
  expect(await waiting(db)).toEqual(["lead voting_closed 1"]);
  expect(await claim(db)).toMatchObject({ kind: "voting_closed", done_count: 1, total_count: 3 });
});

test("the deadline worker tells every admin that voting ended, unless it is reopened", async ({ db }) => {
  await seed(db, "voting");
  // By the deadline worker: nobody acts, so every admin is told.
  await db.exec(`update public.competitions set status = 'review_pending' where id = '${contest}'`);
  expect(await waiting(db)).toEqual(["lead voting_closed 1", "second voting_closed 1"]);
  await db.exec(`update public.competitions set status = 'voting' where id = '${contest}'`);
  expect(await claim(db)).toBeUndefined();
});

test("closing voting again does not revive the first closing, even one being delivered", async ({ db }) => {
  await seed(db, "voting");
  await db.exec(`update public.competitions set status = 'review_pending' where id = '${contest}'`);
  const first = await claim(db);
  await db.owner();
  await db.exec(`update public.competitions set status = 'voting' where id = '${contest}'`);
  await db.as(second);
  await db.query("select public.transition_competition($1,'review_pending')", [contest]);
  expect(await finish(db, first, "sent")).toBe(false);
  // The admin who closed it now is not told of the earlier closing.
  expect(await waiting(db)).toEqual(["lead voting_closed 1"]);
});

test("a request that arrives during a delivery is due at once, a new member after the delay", async ({ db }) => {
  await seed(db);
  await db.exec(`delete from public.web_push_subscriptions where user_id <> '${lead}';
    select public.queue_group_admin_push('${group}', null, kind, interval '0') from unnest(array['join_request', 'member']) kind;
    insert into public.group_join_requests(group_id,user_id) values ('${group}','${newbie}')`);
  for (const row of [await claim(db), await claim(db)]) {
    await db.owner();
    await db.query("select public.queue_group_admin_push($1, null, $2, interval '0')", [group, row.kind]);
    expect(await finish(db, row, "sent")).toBe(true);
  }
  await db.owner();
  expect((await db.query("select kind from public.group_admin_push_queue where event_count > 0 and next_attempt_at <= clock_timestamp()")).rows)
    .toEqual([{ kind: "join_request" }]);
});

test("withdrawn results and a return to draft are news", async ({ db }) => {
  await seed(db, "review_pending");
  await db.exec(`update public.competitions set status = 'results_published' where id = '${contest}';
    update public.competitions set status = 'review_pending' where id = '${contest}'`);
  expect(await waiting(db)).toEqual(["lead results_withdrawn 1", "second results_withdrawn 1"]);
  await db.exec(`update public.competitions set status = 'submission' where id = '${contest}';
    update public.competitions set status = 'draft' where id = '${contest}'`);
  expect((await waiting(db)).filter((line) => line.includes("draft"))).toEqual(["lead returned_to_draft 1", "second returned_to_draft 1"]);
});

test("an admin who opts out or steps down is not notified, even of what is queued", async ({ db }) => {
  await seed(db);
  await db.as(kai);
  await db.query("select public.save_text_submission($1,null,'A','Text')", [contest]);
  await optOut(db, lead);
  expect((await db.query("select public.get_my_group_admin_push($1) enabled", [group])).rows).toEqual([{ enabled: false }]);
  await db.owner();
  await db.exec(`update public.group_members set role = 'member' where user_id = '${second}'`);
  expect(await claim(db)).toBeUndefined();
  await db.as(robin);
  await db.query("select public.save_text_submission($1,null,'B','Text')", [contest]);
  expect(await waiting(db)).toEqual([]);
  await db.as(lead);
  await db.query("select public.set_my_group_admin_push($1,true)", [group]);
  expect((await db.query("select public.get_my_group_admin_push($1) enabled", [group])).rows).toEqual([{ enabled: true }]);
});

test("a failed delivery waits longer, and a dead device is removed", async ({ db }) => {
  await seed(db);
  await optOut(db, second);
  await db.as(kai);
  await db.query("select public.save_text_submission($1,null,'A','Text')", [contest]);
  await finish(db, await claim(db), "retry");
  expect((await db.query("select public.all_group_admin_push_sent() done")).rows).toEqual([{ done: false }]);
  expect(await waiting(db)).toEqual(["lead entry 1"]);
  expect(await finish(db, await claim(db), "expired")).toBe(true);
  await db.owner();
  expect((await db.query("select 1 from public.web_push_subscriptions where user_id = $1", [lead])).rows).toEqual([]);
});

test("members cannot read or change the setting, and no client reads the queue", async ({ db }) => {
  await seed(db);
  await db.as(kai);
  await expect(db.query("select public.get_my_group_admin_push($1)", [group])).rejects.toThrow("administrator");
  await expect(db.query("select public.set_my_group_admin_push($1,true)", [group])).rejects.toThrow("administrator");
  await db.as(lead);
  await expect(db.query("select * from public.claim_group_admin_push()")).rejects.toThrow("permission denied");
  await expect(db.query("select * from public.group_admin_push_queue")).rejects.toThrow("permission denied");
});
