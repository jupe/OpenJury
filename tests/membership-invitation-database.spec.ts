import { expect, test } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";
import { pushSender } from "../lib/web-push";

test("registered accounts accept invitations, new accounts auto-join, and both get membership pushes", async () => {
  test.setTimeout(120_000);
  const db = await PGlite.create();
  const keys = pushSender.generateVAPIDKeys();
  const auth = Buffer.alloc(16, 1).toString("base64url");
  const platformAdmin = "00000000-0000-4000-8000-000000000001";
  const lead = "00000000-0000-4000-8000-000000000002";
  const registered = "00000000-0000-4000-8000-000000000003";
  const newcomer = "00000000-0000-4000-8000-000000000004";
  const club = "00000000-0000-4000-8000-000000000010";
  const choir = "00000000-0000-4000-8000-000000000011";
  const as = async (role: string, id = "") => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    await db.exec(`set role ${role}`);
  };
  const outbox = async () => {
    await db.exec("reset role");
    return (await db.query<{ kind: string; group_id: string; finished: boolean }>(
      "select kind, group_id, finished_at is not null finished from public.membership_push_outbox order by created_at, kind")).rows;
  };
  try {
    await db.exec(await readFile("lib/demo/supabaseShim.sql", "utf8"));
    for (const name of (await readdir("supabase/migrations")).filter((name) => name.endsWith(".sql")).sort()) {
      await db.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
    }
    await db.exec(`
      insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
        ('${platformAdmin}','root@example.com',now(),'{}'),
        ('${lead}','lead@example.com',now(),'{"display_name":"Lee Lead"}'),
        ('${registered}','robin@example.com',now() - interval '1 day','{}');
      insert into public.platform_admins values ('root@example.com');
      insert into public.groups(id,name,created_by) values ('${club}','Club','${lead}'),('${choir}','Choir','${lead}');
      insert into public.group_members values ('${club}','${lead}','admin'),('${choir}','${lead}','admin');
    `);
    await as("authenticated", registered);
    await db.query("select public.save_my_push_subscription($1,$2,$3,'fi')",
      ["https://fcm.googleapis.com/fcm/send/robin", keys.publicKey, auth]);

    // Inviting a registered address queues one push; resending the email does not.
    await as("authenticated", lead);
    await db.query("select public.invite_group_member_by_email($1,$2)", [club, "Robin@example.com"]);
    await db.query("select public.invite_group_member_by_email($1,$2)", [club, "robin@example.com"]);
    await db.query("select public.invite_group_member_by_email($1,$2)", [choir, "robin@example.com"]);
    await db.query("select public.invite_group_member_by_email($1,$2)", [club, "newcomer@example.com"]);
    expect(await outbox()).toEqual([
      { kind: "invited", group_id: club, finished: false }, { kind: "invited", group_id: choir, finished: false },
    ]);

    // The dispatcher claims localized work with the group's name.
    await as("service_role");
    const first = (await db.query<{ id: string; claim_token: string; kind: string; locale: string; group_name: string }>(
      "select * from public.claim_membership_push()")).rows[0];
    expect(first).toMatchObject({ kind: "invited", locale: "fi", group_name: "Club" });
    expect((await db.query("select public.membership_push_claim_active($1,$2) a", [first.id, first.claim_token])).rows[0]).toEqual({ a: true });
    expect((await db.query("select public.finish_membership_push($1,$2,'sent') f", [first.id, first.claim_token])).rows[0]).toEqual({ f: true });
    await expect(db.query("select * from public.claim_membership_push()")).resolves.toBeTruthy();
    await db.exec("reset role");
    await db.exec("update public.membership_push_outbox set claim_token = null, claimed_until = null, attempts = 0 where finished_at is null");

    // Registered accounts are not added silently.
    await as("authenticated", registered);
    expect((await db.query<{ n: number }>("select public.claim_group_invites() n")).rows[0].n).toBe(0);
    expect((await db.query("select group_name, invited_by_name from public.get_my_group_invitations()")).rows).toEqual([
      { group_name: "Club", invited_by_name: "Lee Lead" }, { group_name: "Choir", invited_by_name: "Lee Lead" },
    ]);
    await db.query("select public.decline_my_group_invitation($1)", [choir]);
    // A declined invitation's queued push is retired instead of delivered.
    await as("service_role");
    expect((await db.query("select * from public.claim_membership_push()")).rows).toEqual([]);
    expect((await db.query("select public.all_membership_push_sent() s")).rows[0]).toEqual({ s: true });
    await as("authenticated", registered);
    await db.query("select public.accept_my_group_invitation($1)", [club]);
    await expect(db.query("select public.accept_my_group_invitation($1)", [choir])).rejects.toThrow("no longer available");
    expect((await db.query("select * from public.get_my_group_invitations()")).rows).toEqual([]);

    // Someone who signs up after being invited joins automatically, as before.
    await db.exec("reset role");
    await db.exec(`insert into auth.users(id,email,email_confirmed_at) values ('${newcomer}','newcomer@example.com',now() + interval '1 second')`);
    await as("authenticated", newcomer);
    expect((await db.query<{ n: number }>("select public.claim_group_invites() n")).rows[0].n).toBe(1);

    // A platform admin's direct addition notifies the added person only.
    await as("authenticated", platformAdmin);
    await db.query("select public.platform_admin_add_group_member($1,$2)", [choir, registered]);
    await db.query("select public.platform_admin_add_group_member($1,$2)", [choir, platformAdmin]);
    expect((await outbox()).filter((row) => row.kind === "added")).toEqual([{ kind: "added", group_id: choir, finished: false }]);
    await as("service_role");
    const added = (await db.query<{ kind: string; group_name: string }>("select * from public.claim_membership_push()")).rows[0];
    expect(added).toMatchObject({ kind: "added", group_name: "Choir" });

    // Only the server reads the queue; members cannot read or claim it.
    await as("authenticated", registered);
    await expect(db.query("select * from public.membership_push_outbox")).rejects.toThrow();
    await expect(db.query("select * from public.claim_membership_push()")).rejects.toThrow();
  } finally {
    await db.close();
  }
});
