import { expect, test } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";

test("group admins invite registered users and platform admins add them directly", async () => {
  test.setTimeout(120_000);
  const db = await PGlite.create();
  const platformAdmin = "00000000-0000-4000-8000-000000000001";
  const groupAdmin = "00000000-0000-4000-8000-000000000002";
  const registered = "00000000-0000-4000-8000-000000000003";
  const other = "00000000-0000-4000-8000-000000000004";
  const group = "00000000-0000-4000-8000-000000000010";
  const actor = async (id: string) => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    await db.exec("set role authenticated");
  };
  const members = async () => {
    await db.exec("reset role");
    return (await db.query<{ user_id: string; role: string }>(
      `select user_id, role from public.group_members where group_id = '${group}' order by user_id`)).rows;
  };
  try {
    await db.exec(await readFile("lib/demo/supabaseShim.sql", "utf8"));
    for (const name of (await readdir("supabase/migrations")).filter((name) => name.endsWith(".sql")).sort()) {
      await db.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
    }
    await db.exec(`
      insert into auth.users(id,email) values
        ('${platformAdmin}','root@example.com'),('${groupAdmin}','lead@example.com'),
        ('${registered}','Robin@Example.com'),('${other}','other@example.com');
      insert into public.platform_admins values ('root@example.com');
      insert into public.groups(id,name,created_by) values ('${group}','Club','${groupAdmin}');
      insert into public.group_members values ('${group}','${groupAdmin}','admin');
    `);

    // A group admin invites an already registered, confirmed address.
    await actor(groupAdmin);
    await db.query("select public.invite_group_member_by_email($1, $2)", [group, " robin@example.com "]);
    await expect(db.query("select public.invite_group_member_by_email($1, $2)", [group, "lead@example.com"]))
      .rejects.toThrow("already a member");
    expect((await db.query("select email from public.get_group_email_invites($1)", [group])).rows)
      .toEqual([{ email: "robin@example.com" }]);
    // The registered owner is not added silently: they accept on the dashboard.
    await actor(registered);
    expect((await db.query<{ n: number }>("select public.claim_group_invites() n")).rows[0].n).toBe(0);
    expect((await db.query("select group_name, invited_by_name from public.get_my_group_invitations()")).rows)
      .toEqual([{ group_name: "Club", invited_by_name: "lead@example.com" }]);
    expect((await db.query<{ id: string }>("select public.accept_my_group_invitation($1) id", [group])).rows[0].id).toBe(group);
    expect((await db.query("select * from public.get_my_group_invitations()")).rows).toEqual([]);
    expect(await members()).toEqual([
      { user_id: groupAdmin, role: "admin" }, { user_id: registered, role: "member" },
    ]);
    await actor(groupAdmin);
    await expect(db.query("select public.invite_group_member_by_email($1, $2)", [group, "robin@example.com"]))
      .rejects.toThrow("already a member");

    // Only platform admins add members directly.
    await expect(db.query("select public.platform_admin_add_group_member($1, $2)", [group, other]))
      .rejects.toThrow("Platform administrator access required");
    await db.query("select public.invite_group_member_by_email($1, $2)", [group, "other@example.com"]);
    await actor(platformAdmin);
    await expect(db.query("select public.platform_admin_add_group_member($1, $2, $3)", [group, other, "owner"]))
      .rejects.toThrow("Invalid role");
    await expect(db.query("select public.platform_admin_add_group_member($1, $2)", [group, platformAdmin.replace(/1$/, "9")]))
      .rejects.toThrow("Account not found");
    await expect(db.query("select public.platform_admin_add_group_member($1, $2)", [other, other]))
      .rejects.toThrow("Group not found");
    await db.query("select public.platform_admin_add_group_member($1, $2, $3)", [group, other, "admin"]);
    await expect(db.query("select public.platform_admin_add_group_member($1, $2)", [group, registered]))
      .rejects.toThrow("already a member");
    expect(await members()).toEqual([
      { user_id: groupAdmin, role: "admin" }, { user_id: registered, role: "member" }, { user_id: other, role: "admin" },
    ]);
    // The direct addition fulfilled the pending invitation for the same address.
    expect((await db.query("select count(*)::int n from public.group_email_invites")).rows[0]).toEqual({ n: 0 });
    // The platform admin did not join the group themselves.
    expect((await members()).some((member) => member.user_id === platformAdmin)).toBe(false);
  } finally {
    await db.close();
  }
});
