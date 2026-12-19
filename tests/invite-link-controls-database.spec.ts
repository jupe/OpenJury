import { expect, test } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";

test("invite links enforce join limits, approval, and record who joined through them", async () => {
  test.setTimeout(120_000);
  const db = await PGlite.create();
  const admin = "00000000-0000-4000-8000-000000000001";
  const ana = "00000000-0000-4000-8000-000000000002";
  const ben = "00000000-0000-4000-8000-000000000003";
  const cy = "00000000-0000-4000-8000-000000000004";
  const dee = "00000000-0000-4000-8000-000000000005";
  const newbie = "00000000-0000-4000-8000-000000000006";
  const group = "00000000-0000-4000-8000-000000000010";
  const as = async (role: string, id = "") => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    await db.exec(`set role ${role}`);
  };
  const joinWith = async (id: string, token: string) => {
    await as("authenticated", id);
    return (await db.query("select * from public.use_group_invite($1)", [token])).rows[0];
  };
  try {
    await db.exec(await readFile("lib/demo/supabaseShim.sql", "utf8"));
    for (const name of (await readdir("supabase/migrations")).filter((name) => name.endsWith(".sql")).sort()) {
      await db.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
    }
    await db.exec(`
      insert into auth.users(id,email,raw_user_meta_data) values
        ('${admin}','lead@example.com','{}'),('${ana}','ana@example.com','{"display_name":"Ana"}'),
        ('${ben}','ben@example.com','{}'),('${cy}','cy@example.com','{}'),('${dee}','dee@example.com','{}'),
        ('${newbie}','newbie@users.openjury.invalid','{}');
      insert into public.groups(id,name,created_by) values ('${group}','Club','${admin}');
      insert into public.group_members values ('${group}','${admin}','admin');
    `);

    // A link with a limit of two admits two new members, then stops.
    await as("authenticated", admin);
    await expect(db.query("select public.create_group_invite($1, 0)", [group])).rejects.toThrow("join limit");
    const limited = (await db.query<{ t: string }>("select public.create_group_invite($1, 2) t", [group])).rows[0].t;
    // The original one-argument call still works.
    const open = (await db.query<{ t: string }>("select public.create_group_invite($1) t", [group])).rows[0].t;
    expect(await joinWith(ana, limited)).toEqual({ group_id: group, status: "joined" });
    // Existing members do not use up the link.
    expect(await joinWith(ana, limited)).toEqual({ group_id: group, status: "member" });
    expect(await joinWith(ben, limited)).toEqual({ group_id: group, status: "joined" });
    await as("authenticated", cy);
    await expect(db.query("select * from public.use_group_invite($1)", [limited])).rejects.toThrow("join limit");
    expect((await db.query("select * from public.get_group_invite($1)", [limited])).rows).toEqual([]);
    // Members still see the full link as theirs.
    await as("authenticated", ana);
    expect((await db.query("select is_member from public.get_group_invite($1)", [limited])).rows).toEqual([{ is_member: true }]);
    await as("anon");
    expect((await db.query("select * from public.get_invite_preview($1)", [limited])).rows).toEqual([]);
    expect((await db.query("select group_name from public.get_invite_preview($1)", [open])).rows).toEqual([{ group_name: "Club" }]);
    // The old RPC joins through the same rules.
    await as("authenticated", cy);
    expect((await db.query("select public.accept_group_invite($1) g", [open])).rows[0]).toEqual({ g: group });

    await as("authenticated", admin);
    const links = (await db.query<{ token: string; max_uses: number | null; use_count: number; requires_approval: boolean }>(
      "select token, max_uses, use_count, requires_approval from public.get_group_invite_links($1)", [group])).rows;
    expect(links).toEqual(expect.arrayContaining([
      { token: limited, max_uses: 2, use_count: 2, requires_approval: false },
      { token: open, max_uses: null, use_count: 1, requires_approval: false },
    ]));

    // Approval links queue requests; approving counts a use and records the link.
    const approval = (await db.query<{ t: string }>("select public.create_group_invite($1, 1, true) t", [group])).rows[0].t;
    expect(await joinWith(dee, approval)).toEqual({ group_id: group, status: "pending" });
    expect(await joinWith(dee, approval)).toEqual({ group_id: group, status: "pending" });
    expect((await db.query("select is_member, is_pending, requires_approval from public.get_group_invite($1)", [approval])).rows)
      .toEqual([{ is_member: false, is_pending: true, requires_approval: true }]);
    expect((await db.query("select group_name from public.get_my_group_join_requests()")).rows).toEqual([{ group_name: "Club" }]);
    await expect(db.query("select * from public.get_group_join_requests($1)", [group])).rejects.toThrow("Group administrator");
    await expect(db.query("select public.approve_group_join_request($1,$2)", [group, dee])).rejects.toThrow("Group administrator");

    // New username accounts wait just like signed-in visitors.
    await as("service_role");
    await db.exec("reset role");
    await db.exec(`update public.group_invites set max_uses = 2 where token = '${approval}'`);
    await as("service_role");
    expect((await db.query("select * from public.register_invited_account($1,$2,$3)", [approval, newbie, "newbie"])).rows)
      .toEqual([{ group_id: group, status: "pending" }]);

    await as("authenticated", admin);
    const requests = (await db.query<{ user_id: string; display_name: string | null; invite_created_at: Date | null }>(
      "select * from public.get_group_join_requests($1)", [group])).rows;
    expect(requests.map((request) => request.user_id)).toEqual([dee, newbie]);
    expect(requests[0].invite_created_at).toBeTruthy();
    await db.query("select public.approve_group_join_request($1,$2)", [group, dee]);
    await db.query("select public.decline_group_join_request($1,$2)", [group, newbie]);
    await expect(db.query("select public.approve_group_join_request($1,$2)", [group, newbie])).rejects.toThrow("no longer waiting");
    expect((await db.query("select * from public.get_group_join_requests($1)", [group])).rows).toEqual([]);
    await db.exec("reset role");
    expect((await db.query("select use_count from public.group_invites where token = $1", [approval])).rows).toEqual([{ use_count: 1 }]);
    await as("authenticated", admin);

    // Members show the link they came through, also after it is revoked.
    const linkIds = Object.fromEntries((await db.query<{ id: string; token: string }>("select id, token from public.get_group_invite_links($1)", [group])).rows
      .map((link) => [link.token, link.id]));
    await db.query("select public.revoke_group_invite($1)", [linkIds[limited]]);
    const members = Object.fromEntries((await db.query<{ user_id: string; joined_via_invite_id: string | null; joined_via_invite_revoked: boolean | null }>(
      "select user_id, joined_via_invite_id, joined_via_invite_revoked from public.get_group_members($1)", [group])).rows
      .map((member) => [member.user_id, member]));
    expect(members[ana]).toMatchObject({ joined_via_invite_id: linkIds[limited], joined_via_invite_revoked: true });
    expect(members[cy]).toMatchObject({ joined_via_invite_id: linkIds[open], joined_via_invite_revoked: false });
    expect(members[dee]).toMatchObject({ joined_via_invite_id: linkIds[approval] });
    expect(members[admin]).toMatchObject({ joined_via_invite_id: null });

    // A requester may withdraw, and becoming a member any other way settles the request.
    const second = (await db.query<{ t: string }>("select public.create_group_invite($1, null, true) t", [group])).rows[0].t;
    await db.exec("reset role");
    await db.exec(`insert into auth.users(id,email) values ('00000000-0000-4000-8000-000000000007','eve@example.com')`);
    const eve = "00000000-0000-4000-8000-000000000007";
    expect(await joinWith(eve, second)).toEqual({ group_id: group, status: "pending" });
    await db.query("select public.withdraw_group_join_request($1)", [group]);
    expect((await db.query("select * from public.get_my_group_join_requests()")).rows).toEqual([]);
    expect(await joinWith(eve, second)).toEqual({ group_id: group, status: "pending" });
    await db.exec("reset role");
    await db.exec(`insert into public.group_members(group_id,user_id) values ('${group}','${eve}')`);
    expect((await db.query("select count(*)::int n from public.group_join_requests")).rows[0]).toEqual({ n: 0 });
    // Deleting the account that created links keeps the members, without the link reference.
    await db.exec(`delete from auth.users where id = '${dee}'`);
    expect((await db.query("select count(*)::int n from public.group_members")).rows[0]).toEqual({ n: 5 });
  } finally {
    await db.close();
  }
});
