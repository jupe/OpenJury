import { expect, test } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";

test("pending invites flag registered addresses and platform admins find accounts only by exact match", async () => {
  test.setTimeout(120_000);
  const db = await PGlite.create();
  const root = "00000000-0000-4000-8000-000000000001";
  const lead = "00000000-0000-4000-8000-000000000002";
  const robin = "00000000-0000-4000-8000-000000000003";
  const kim = "00000000-0000-4000-8000-000000000004";
  const group = "00000000-0000-4000-8000-000000000010";
  const as = async (id: string) => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    await db.exec("set role authenticated");
  };
  try {
    await db.exec(await readFile("lib/demo/supabaseShim.sql", "utf8"));
    for (const name of (await readdir("supabase/migrations")).filter((name) => name.endsWith(".sql")).sort()) {
      await db.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
    }
    await db.exec(`
      insert into auth.users(id,email,raw_user_meta_data) values
        ('${root}','root@example.com','{}'),('${lead}','lead@example.com','{}'),
        ('${robin}','robin@users.openjury.invalid','{"display_name":"Robin Park"}'),
        ('${kim}','Kim@Example.com','{}');
      insert into auth.users(id,email,email_confirmed_at) values
        ('00000000-0000-4000-8000-000000000005','unconfirmed@example.com',null);
      insert into public.account_usernames(user_id,username) values ('${robin}','robin');
      insert into public.platform_admins values ('root@example.com');
      insert into public.groups(id,name,created_by) values ('${group}','Club','${lead}');
      insert into public.group_members values ('${group}','${lead}','admin'),('${group}','${robin}','member');
    `);

    await as(lead);
    for (const email of ["kim@example.com", "new@example.com", "unconfirmed@example.com"]) {
      await db.query("select public.invite_group_member_by_email($1,$2)", [group, email]);
    }
    expect((await db.query("select email, registered from public.get_group_email_invites($1)", [group])).rows).toEqual([
      { email: "kim@example.com", registered: true },
      { email: "new@example.com", registered: false },
      { email: "unconfirmed@example.com", registered: false },
    ]);
    // Only platform admins look accounts up.
    await expect(db.query("select * from public.find_account_for_group($1,$2)", [group, "robin"]))
      .rejects.toThrow("Platform administrator access required");

    await as(root);
    const find = async (query: string) => (await db.query("select * from public.find_account_for_group($1,$2)", [group, query])).rows;
    expect(await find(" @Robin ")).toEqual([{ user_id: robin, display_name: "Robin Park", email: "robin@users.openjury.invalid", is_member: true }]);
    expect(await find("robin")).toHaveLength(1);
    expect(await find("KIM@example.com")).toEqual([{ user_id: kim, display_name: null, email: "Kim@Example.com", is_member: false }]);
    for (const partial of ["rob", "kim", "example.com", "%", "@", "", "@%"]) expect(await find(partial)).toEqual([]);
    await expect(db.query("select * from public.find_account_for_group($1,$2)", [robin, "robin"])).rejects.toThrow("Group not found");
    // Accounts being deleted are not offered.
    await db.exec("reset role");
    await db.exec(`insert into public.account_deletion_requests values ('${kim}')`);
    await as(root);
    expect(await find("kim@example.com")).toEqual([]);
  } finally {
    await db.close();
  }
});
