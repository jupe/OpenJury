import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const admin = "00000000-0000-4000-8000-000000000001";
const ana = "00000000-0000-4000-8000-000000000002";
const ben = "00000000-0000-4000-8000-000000000003";
const cy = "00000000-0000-4000-8000-000000000004";
const dee = "00000000-0000-4000-8000-000000000005";
const newbie = "00000000-0000-4000-8000-000000000006";
const eve = "00000000-0000-4000-8000-000000000007";
const group = "00000000-0000-4000-8000-000000000010";

async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email,raw_user_meta_data) values
      ('${admin}','lead@example.com','{}'),('${ana}','ana@example.com','{"display_name":"Ana"}'),
      ('${ben}','ben@example.com','{}'),('${cy}','cy@example.com','{}'),('${dee}','dee@example.com','{}'),
      ('${newbie}','newbie@users.openjury.invalid','{}'),('${eve}','eve@example.com','{}');
    insert into public.groups(id,name,created_by) values ('${group}','Club','${admin}');
    insert into public.group_members values ('${group}','${admin}','admin');
  `);
}

/** Creates a link as the group admin: create_group_invite(group[, max_uses[, requires_approval]]). */
async function createLink(db: TestDatabase, args = "") {
  await db.as(admin);
  return (await db.query<{ t: string }>(`select public.create_group_invite($1${args}) t`, [group])).rows[0].t;
}

async function joinWith(db: TestDatabase, id: string, token: string) {
  await db.as(id);
  return (await db.query("select * from public.use_group_invite($1)", [token])).rows[0];
}

test("a join limit admits that many new members, and members do not use it up", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await expect(db.query("select public.create_group_invite($1, 0)", [group])).rejects.toThrow("join limit");
  const limited = await createLink(db, ", 2");
  // The original one-argument call still works.
  const open = await createLink(db);
  expect(await joinWith(db, ana, limited)).toEqual({ group_id: group, status: "joined" });
  expect(await joinWith(db, ana, limited)).toEqual({ group_id: group, status: "member" });
  expect(await joinWith(db, ben, limited)).toEqual({ group_id: group, status: "joined" });
  await db.as(cy);
  await expect(db.query("select * from public.use_group_invite($1)", [limited])).rejects.toThrow("join limit");
  expect((await db.query("select * from public.get_group_invite($1)", [limited])).rows).toEqual([]);
  // Members still see the full link as theirs.
  await db.as(ana);
  expect((await db.query("select is_member from public.get_group_invite($1)", [limited])).rows).toEqual([{ is_member: true }]);
  await db.as("", "anon");
  expect((await db.query("select * from public.get_invite_preview($1)", [limited])).rows).toEqual([]);
  expect((await db.query("select group_name from public.get_invite_preview($1)", [open])).rows).toEqual([{ group_name: "Club" }]);
  // The old RPC joins through the same rules.
  await db.as(cy);
  expect((await db.query("select public.accept_group_invite($1) g", [open])).rows[0]).toEqual({ g: group });
  await db.as(admin);
  expect((await db.query("select token, max_uses, use_count, requires_approval from public.get_group_invite_links($1)", [group])).rows)
    .toEqual(expect.arrayContaining([
      { token: limited, max_uses: 2, use_count: 2, requires_approval: false },
      { token: open, max_uses: null, use_count: 1, requires_approval: false },
    ]));
});

test("approval links queue requests, also for new username accounts, and approving counts a use", async ({ db }) => {
  await seed(db);
  const approval = await createLink(db, ", 2, true");
  expect(await joinWith(db, dee, approval)).toEqual({ group_id: group, status: "pending" });
  expect(await joinWith(db, dee, approval)).toEqual({ group_id: group, status: "pending" });
  expect((await db.query("select is_member, is_pending, requires_approval from public.get_group_invite($1)", [approval])).rows)
    .toEqual([{ is_member: false, is_pending: true, requires_approval: true }]);
  expect((await db.query("select group_name from public.get_my_group_join_requests()")).rows).toEqual([{ group_name: "Club" }]);
  await expect(db.query("select * from public.get_group_join_requests($1)", [group])).rejects.toThrow("Group administrator");
  await expect(db.query("select public.approve_group_join_request($1,$2)", [group, dee])).rejects.toThrow("Group administrator");

  await db.as("", "service_role");
  expect((await db.query("select * from public.register_invited_account($1,$2,$3)", [approval, newbie, "newbie"])).rows)
    .toEqual([{ group_id: group, status: "pending" }]);

  await db.as(admin);
  const requests = (await db.query<{ user_id: string; invite_created_at: Date | null }>(
    "select * from public.get_group_join_requests($1)", [group])).rows;
  expect(requests.map((request) => request.user_id)).toEqual([dee, newbie]);
  expect(requests[0].invite_created_at).toBeTruthy();
  await db.query("select public.approve_group_join_request($1,$2)", [group, dee]);
  await db.query("select public.decline_group_join_request($1,$2)", [group, newbie]);
  await expect(db.query("select public.approve_group_join_request($1,$2)", [group, newbie])).rejects.toThrow("no longer waiting");
  expect((await db.query("select * from public.get_group_join_requests($1)", [group])).rows).toEqual([]);
  await db.owner();
  expect((await db.query("select use_count from public.group_invites where token = $1", [approval])).rows).toEqual([{ use_count: 1 }]);
});

test("members show the link they joined through, also after it is revoked", async ({ db }) => {
  await seed(db);
  const limited = await createLink(db, ", 2");
  const open = await createLink(db);
  await joinWith(db, ana, limited);
  await joinWith(db, cy, open);
  await db.as(admin);
  const linkIds = Object.fromEntries((await db.query<{ id: string; token: string }>(
    "select id, token from public.get_group_invite_links($1)", [group])).rows.map((link) => [link.token, link.id]));
  await db.query("select public.revoke_group_invite($1)", [linkIds[limited]]);
  const members = Object.fromEntries((await db.query<{ user_id: string }>(
    "select user_id, joined_via_invite_id, joined_via_invite_revoked from public.get_group_members($1)", [group])).rows
    .map((member) => [member.user_id, member]));
  expect(members[ana]).toMatchObject({ joined_via_invite_id: linkIds[limited], joined_via_invite_revoked: true });
  expect(members[cy]).toMatchObject({ joined_via_invite_id: linkIds[open], joined_via_invite_revoked: false });
  expect(members[admin]).toMatchObject({ joined_via_invite_id: null });
});

test("requesters may withdraw, other ways of joining settle requests, and deleting a link's creator keeps members", async ({ db }) => {
  await seed(db);
  const approval = await createLink(db, ", null, true");
  expect(await joinWith(db, eve, approval)).toEqual({ group_id: group, status: "pending" });
  await db.query("select public.withdraw_group_join_request($1)", [group]);
  expect((await db.query("select * from public.get_my_group_join_requests()")).rows).toEqual([]);
  expect(await joinWith(db, eve, approval)).toEqual({ group_id: group, status: "pending" });
  await db.owner();
  await db.exec(`insert into public.group_members(group_id,user_id) values ('${group}','${eve}')`);
  expect((await db.query("select count(*)::int n from public.group_join_requests")).rows[0]).toEqual({ n: 0 });

  const open = await createLink(db);
  await joinWith(db, ana, open);
  await db.owner();
  await db.exec(`delete from auth.users where id = '${admin}'`);
  expect((await db.query("select user_id from public.group_members order by user_id")).rows).toEqual([{ user_id: ana }, { user_id: eve }]);
});
