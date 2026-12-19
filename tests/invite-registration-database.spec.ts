import { expect, test } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";
import { USERNAME_EMAIL_DOMAIN } from "../lib/usernames";

test("invite links expire, preview without sign-in, and register unique usernames", async () => {
  test.setTimeout(120_000);
  const db = await PGlite.create();
  const admin = "00000000-0000-4000-8000-000000000001";
  const robin = "00000000-0000-4000-8000-000000000002";
  const robinTwin = "00000000-0000-4000-8000-000000000003";
  const group = "00000000-0000-4000-8000-000000000010";
  const competition = "00000000-0000-4000-8000-000000000020";
  const as = async (role: string, id = "") => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    await db.exec(`set role ${role}`);
  };
  try {
    await db.exec(await readFile("lib/demo/supabaseShim.sql", "utf8"));
    for (const name of (await readdir("supabase/migrations")).filter((name) => name.endsWith(".sql")).sort()) {
      await db.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
    }
    await db.exec(`
      insert into auth.users(id,email) values ('${admin}','lead@example.com'),
        ('${robin}','robin@users.openjury.invalid'),('${robinTwin}','robin2@users.openjury.invalid');
      insert into public.groups(id,name,created_by) values ('${group}','Club','${admin}');
      insert into public.group_members values ('${group}','${admin}','admin');
      insert into public.competitions(id,group_id,name,event_type) values ('${competition}','${group}','Bake-off','live');
    `);
    // The database and the app agree on the reserved domain.
    expect((await db.query("select public.username_email_domain() d")).rows[0]).toEqual({ d: USERNAME_EMAIL_DOMAIN });
    expect((await db.query("select public.is_username_account_email(' Robin@USERS.openjury.invalid ') a, public.is_username_account_email('robin@openjury.invalid') b")).rows[0])
      .toEqual({ a: true, b: false });
    await as("authenticated", admin);
    const token = (await db.query<{ token: string }>("select public.create_group_invite($1) token", [group])).rows[0].token;
    const links = (await db.query<{ expires_at: Date; created_at: Date }>("select * from public.get_group_invite_links($1)", [group])).rows;
    expect(links).toHaveLength(1);
    const days = (links[0].expires_at.getTime() - links[0].created_at.getTime()) / 86_400_000;
    expect(days).toBeCloseTo(7, 3);

    // The token alone shows the group's name, also before sign-in.
    await as("anon");
    expect((await db.query("select group_name from public.get_invite_preview($1)", [token])).rows).toEqual([{ group_name: "Club" }]);
    expect((await db.query("select * from public.get_invite_preview($1)", ["0".repeat(64)])).rows).toEqual([]);
    // Only the server registers accounts.
    await expect(db.query("select public.register_invited_account($1,$2,$3)", [token, robin, "robin"])).rejects.toThrow();
    await as("authenticated", robin);
    await expect(db.query("select public.register_invited_account($1,$2,$3)", [token, robin, "robin"])).rejects.toThrow();

    await as("service_role");
    await expect(db.query("select public.register_invited_account($1,$2,$3)", [token, robin, "someone-else"]))
      .rejects.toThrow("Account not found");
    expect((await db.query("select * from public.register_invited_account($1,$2,$3)", [token, robin, " Robin "])).rows)
      .toEqual([{ group_id: group, status: "joined" }]);
    // A username is registered once, and stays unique even if Auth allowed a second account.
    await expect(db.query("select public.register_invited_account($1,$2,$3)", [token, robin, "robin"]))
      .rejects.toThrow("already taken");
    await db.exec("reset role");
    await expect(db.exec(`insert into public.account_usernames values ('${robinTwin}','ROBIN')`)).rejects.toThrow();
    await expect(db.exec(`insert into public.account_usernames values ('${robinTwin}','robin')`)).rejects.toThrow();
    await expect(db.exec(`insert into public.account_usernames values ('${robinTwin}','a..b')`)).rejects.toThrow();
    expect((await db.query(`select role from public.group_members where user_id = '${robin}'`)).rows).toEqual([{ role: "member" }]);

    // Reserved addresses get no competition start emails.
    await as("authenticated", admin);
    await db.query("select public.start_competition($1, true)", [competition]);
    await db.exec("reset role");
    expect((await db.query("select email from public.competition_start_email_outbox")).rows)
      .toEqual([{ email: "lead@example.com" }]);

    // Expired and revoked links stop working everywhere.
    await db.exec(`update public.group_invites set expires_at = now() - interval '1 second'`);
    await as("anon");
    expect((await db.query("select * from public.get_invite_preview($1)", [token])).rows).toEqual([]);
    await as("authenticated", robinTwin);
    expect((await db.query("select * from public.get_group_invite($1)", [token])).rows).toEqual([]);
    await expect(db.query("select public.accept_group_invite($1)", [token])).rejects.toThrow("invalid or has been revoked");
    await as("service_role");
    await expect(db.query("select public.register_invited_account($1,$2,$3)", [token, robinTwin, "robin2"]))
      .rejects.toThrow("invalid or has expired");
    await as("authenticated", admin);
    expect((await db.query("select * from public.get_group_invite_links($1)", [group])).rows).toEqual([]);

    // Deleting the account frees its username.
    await db.exec("reset role");
    await db.exec(`delete from auth.users where id = '${robin}'`);
    expect((await db.query("select count(*)::int n from public.account_usernames")).rows[0]).toEqual({ n: 0 });
  } finally {
    await db.close();
  }
});
