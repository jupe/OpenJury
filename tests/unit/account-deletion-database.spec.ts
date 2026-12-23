import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const admin = "00000000-0000-4000-8000-000000000001";
const member = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const group = "00000000-0000-4000-8000-000000000010";
const competition = "00000000-0000-4000-8000-000000000020";
const entry = "00000000-0000-4000-8000-000000000030";
const otherEntry = "00000000-0000-4000-8000-000000000031";
const category = "00000000-0000-4000-8000-000000000040";
const key = (fill: number, length: number) => Buffer.alloc(length, fill).toString("base64url");

async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email,last_sign_in_at) values
      ('${admin}','admin@example.com',now()),('${member}','member@example.com',now()),('${outsider}','other@example.com',null);
    insert into public.platform_admins values ('admin@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Shared group','${member}');
    insert into public.group_members values ('${group}','${member}','admin'),('${group}','${outsider}','member');
    insert into public.competitions(id,group_id,name,event_type) values ('${competition}','${group}','Shared competition','live');
    insert into public.categories(id,competition_id,name) values ('${category}','${competition}','Quality');
    insert into public.entries(id,competition_id,creator_id,title) values
      ('${entry}','${competition}','${member}','Private entry'),('${otherEntry}','${competition}','${outsider}','Retained entry');
    insert into public.votes(entry_id,voter_id,category_id,score) values
      ('${entry}','${outsider}','${category}',3),('${otherEntry}','${member}','${category}',4);
    insert into public.entry_disqualification_events(entry_id,actor_id,reason) values
      ('${entry}','${admin}','Private reason'),('${otherEntry}','${member}','Personal reason');
    insert into public.published_competition_results(competition_id,entry_id,rank,score,vote_count,title,creator_id)
      values ('${competition}','${entry}',1,3,1,'Private title','${member}');
    insert into public.competition_participants values ('${competition}','${member}','participant',now());
    insert into public.group_invites(group_id,created_by) values ('${group}','${member}');
    insert into public.group_email_invites(group_id,email,invited_by) values
      ('${group}','member@example.com','${admin}'),('${group}','pending@example.com','${member}');
    insert into public.competition_start_email_outbox(competition_id,user_id,started_by,email,competition_name,group_name)
      values ('${competition}','${member}','${admin}','member@example.com','Shared competition','Shared group');
    insert into public.web_push_subscriptions(user_id,endpoint,p256dh,auth,locale)
      values ('${member}','https://web.push.apple.com/member-device',
        '${Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url")}','${key(1, 16)}','en');
    insert into public.competition_push_events(competition_id,phase) values ('${competition}','submission');
    insert into public.competition_push_outbox(event_id,subscription_id)
      select event.id, subscription.id from public.competition_push_events event
        cross join public.web_push_subscriptions subscription;
    insert into storage.objects(bucket_id,name,owner_id) values
      ('competition-submissions','${competition}/${entry}/photo.jpg','${member}'),
      ('competition-submissions','unlinked/photo.jpg','${member}'),
      ('competition-submissions','${competition}/${otherEntry}/retained.jpg','${outsider}');
  `);
}

async function removeMedia(db: TestDatabase, owner: string) {
  await db.owner();
  await db.exec(`delete from storage.objects where owner_id = '${owner}'`);
}

test("members cannot list users, read activity, or delete someone else", async ({ db }) => {
  await seed(db);
  await db.as(member);
  await db.query("select public.record_my_activity()");
  await expect(db.query("select * from public.get_platform_users()")).rejects.toThrow("Platform administrator");
  await expect(db.query("select * from public.user_activity")).rejects.toThrow();
  await expect(db.query("select public.prepare_account_deletion($1)", [outsider])).rejects.toThrow("Account deletion access");
  await expect(db.query("select public.delete_account($1)", [outsider])).rejects.toThrow("Account deletion access");
  await db.as(member, "anon");
  await expect(db.query("select public.delete_account($1)", [member])).rejects.toThrow();
});

test("platform admins list users with their groups and last activity", async ({ db }) => {
  await seed(db);
  await db.as(member);
  await db.query("select public.record_my_activity()");
  await db.as(admin);
  const users = (await db.query<{ id: string; groups: unknown[]; last_active_at: string | null; last_seen_at: string | null; last_sign_in_at: string | null }>("select * from public.get_platform_users()")).rows;
  expect(users).toHaveLength(3);
  expect(users.find((user) => user.id === member)?.groups).toEqual([{ id: group, name: "Shared group", role: "admin" }]);
  expect(users.find((user) => user.id === member)?.last_active_at).toBeTruthy();
  expect(users.find((user) => user.id === outsider)?.last_active_at).toBeNull();
  // Presence comes from recorded activity only; sign-ins are reported apart.
  expect(users.find((user) => user.id === member)?.last_seen_at).toBeTruthy();
  expect(users.find((user) => user.id === outsider)?.last_seen_at).toBeNull();
  expect(users.every((user) => "last_sign_in_at" in user)).toBe(true);
  expect((await db.query("select * from public.get_platform_users(100)")).rows).toEqual([]);
  await expect(db.query("select * from public.get_platform_users(-1)")).rejects.toThrow("Invalid offset");
});

test("activity keeps the latest use of the app and of a browser apart", async ({ db }) => {
  await seed(db);
  await db.as(member);
  await db.query("select public.record_my_activity(true)");
  await db.query("select public.record_my_activity(false)");
  // Clients from before modes were recorded: activity, but no mode.
  await db.as(outsider);
  await db.query("select public.record_my_activity()");
  await db.as(admin);
  const users = (await db.query<{ id: string; last_seen_at: Date | null; last_app_at: Date | null; last_browser_at: Date | null }>("select * from public.get_platform_users()")).rows;
  const both = users.find((user) => user.id === member)!;
  expect(both.last_app_at).toBeTruthy();
  expect(both.last_browser_at).toEqual(both.last_seen_at);
  expect(users.find((user) => user.id === outsider)).toMatchObject({ last_seen_at: expect.anything(), last_app_at: null, last_browser_at: null });
});

test("deletion blocks uploads and waits until the account's media is removed", async ({ db }) => {
  await seed(db);
  await db.as(member);
  expect((await db.query("select * from public.prepare_account_deletion($1)", [member])).rows).toHaveLength(2);
  expect((await db.query("select public.account_allows_upload() allowed")).rows[0]).toEqual({ allowed: false });
  await expect(db.query("select public.delete_account($1)", [member])).rejects.toThrow("media cleanup required");
});

test("owners delete their personal data while shared groups, competitions and others' entries remain", async ({ db }) => {
  await seed(db);
  await db.as(member);
  await db.query("select * from public.prepare_account_deletion($1)", [member]);
  await removeMedia(db, member);
  await db.as(member);
  await db.query("select public.delete_account($1)", [member]);
  await expect(db.query("select public.record_my_activity()")).rejects.toThrow("Authentication required");
  await expect(db.query("select public.delete_account($1)", [outsider])).rejects.toThrow("Account deletion access");
  await db.owner();
  const counts = (await db.query<Record<string, number>>(`select
    (select count(*)::int from public.votes) votes,
    (select count(*)::int from public.entry_disqualification_events) disqualifications,
    (select count(*)::int from public.published_competition_results) results,
    (select count(*)::int from public.competition_participants) participants,
    (select count(*)::int from public.group_invites) links,
    (select count(*)::int from public.group_email_invites) email_invites,
    (select count(*)::int from public.user_activity) activity,
    (select count(*)::int from public.account_deletion_requests) requests,
    (select count(*)::int from public.competition_start_email_outbox) start_emails,
    (select count(*)::int from public.web_push_subscriptions) subscriptions,
    (select count(*)::int from public.competition_push_outbox) pushes,
    (select count(*)::int from public.competitions) competitions,
    (select count(*)::int from storage.objects) media`)).rows[0];
  expect(counts).toEqual({ votes: 0, disqualifications: 0, results: 0, participants: 0, links: 0, email_invites: 0,
    activity: 0, requests: 0, start_emails: 0, subscriptions: 0, pushes: 0, competitions: 1, media: 1 });
  expect((await db.query("select created_by from public.groups")).rows[0]).toEqual({ created_by: null });
  expect((await db.query("select id from public.entries")).rows).toEqual([{ id: otherEntry }]);
});

test("platform admins delete other accounts once their media is removed", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await db.query("select public.prepare_account_deletion($1)", [outsider]);
  await removeMedia(db, outsider);
  await db.as(admin);
  await db.query("select public.delete_account($1)", [outsider]);
  await db.owner();
  expect((await db.query("select count(*)::int n from auth.users")).rows[0]).toEqual({ n: 2 });
});

test("a platform admin may delete their own account, ending their access", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await db.query("select public.prepare_account_deletion($1)", [admin]);
  await db.query("select public.delete_account($1)", [admin]);
  await expect(db.query("select * from public.get_platform_users()")).rejects.toThrow("Platform administrator");
  await db.owner();
  expect((await db.query("select count(*)::int n from public.platform_admins")).rows[0]).toEqual({ n: 0 });
});
