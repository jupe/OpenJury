import { expect, test } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";

test("usernames resolve to the current email and username accounts verify an added email", async () => {
  test.setTimeout(120_000);
  const db = await PGlite.create();
  const admin = "00000000-0000-4000-8000-000000000001";
  const robin = "00000000-0000-4000-8000-000000000002";
  const ordinary = "00000000-0000-4000-8000-000000000003";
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
      insert into auth.users(id,email) values ('${admin}','root@example.com'),
        ('${robin}','robin@users.openjury.invalid'),('${ordinary}','taken@example.com');
      insert into public.platform_admins values ('root@example.com');
      insert into public.account_usernames(user_id, username) values ('${robin}','robin');
      insert into public.groups(id,name,created_by) values ('${group}','Club','${admin}');
      insert into public.group_members values ('${group}','${admin}','admin'),('${group}','${robin}','member');
      insert into public.competitions(id,group_id,name,event_type) values ('${competition}','${group}','Bake-off','live');
    `);

    // Only the server resolves usernames.
    for (const role of ["anon", "authenticated"]) {
      await as(role, robin);
      await expect(db.query("select public.get_username_sign_in_email('robin')")).rejects.toThrow();
      await expect(db.query("select public.get_account_username($1)", [robin])).rejects.toThrow();
      await expect(db.query("select public.start_account_email_verification($1,'robin@example.com','h')", [robin])).rejects.toThrow();
    }
    await as("service_role");
    expect((await db.query("select public.get_username_sign_in_email(' Robin ') e")).rows[0]).toEqual({ e: "robin@users.openjury.invalid" });
    expect((await db.query("select public.get_username_sign_in_email('nobody') e")).rows[0]).toEqual({ e: null });
    expect((await db.query("select public.get_account_username($1) u", [robin])).rows[0]).toEqual({ u: "robin" });
    expect((await db.query("select public.get_account_username($1) u", [ordinary])).rows[0]).toEqual({ u: null });

    // Adding an email: only username accounts, real and unused addresses.
    await expect(db.query("select public.start_account_email_verification($1,'x@example.com','h')", [ordinary]))
      .rejects.toThrow("Only username accounts");
    for (const email of ["not-an-email", "other@users.openjury.invalid"]) {
      await expect(db.query("select public.start_account_email_verification($1,$2,'h')", [robin, email]))
        .rejects.toThrow("valid email");
    }
    await expect(db.query("select public.start_account_email_verification($1,'TAKEN@example.com','h')", [robin]))
      .rejects.toThrow("already used");
    await db.query("select public.start_account_email_verification($1,' Robin@Example.com ','right')", [robin]);
    const confirm = async (hash: string) =>
      (await db.query<{ r: { status: string; email?: string } }>("select public.confirm_account_email_verification($1,$2) r", [robin, hash])).rows[0].r;
    expect(await confirm("wrong")).toEqual({ status: "wrong" });
    expect(await confirm("right")).toEqual({ status: "ok", email: "robin@example.com" });
    expect(await confirm("right")).toEqual({ status: "expired" });

    // Wrong guesses are counted even though each is reported, not raised.
    await db.query("select public.start_account_email_verification($1,'robin@example.com','right')", [robin]);
    for (let attempt = 0; attempt < 5; attempt++) expect(await confirm("wrong")).toEqual({ status: "wrong" });
    expect(await confirm("right")).toEqual({ status: "expired" });
    await db.query("select public.start_account_email_verification($1,'robin@example.com','right')", [robin]);
    await db.exec("reset role");
    await db.exec("update public.account_email_verifications set expires_at = now() - interval '1 second'");
    await as("service_role");
    expect(await confirm("right")).toEqual({ status: "expired" });

    // After the server sets the verified address, the username still resolves and emails reach it.
    await db.exec("reset role");
    await db.exec(`update auth.users set email = 'robin@example.com' where id = '${robin}'`);
    await as("service_role");
    expect((await db.query("select public.get_username_sign_in_email('robin') e")).rows[0]).toEqual({ e: "robin@example.com" });
    await as("authenticated", admin);
    await db.query("select public.start_competition($1, true)", [competition]);
    await db.exec("reset role");
    expect((await db.query("select email from public.competition_start_email_outbox order by email")).rows)
      .toEqual([{ email: "robin@example.com" }, { email: "root@example.com" }]);

    // Platform admins see which accounts are username accounts.
    await as("authenticated", admin);
    const users = (await db.query<{ id: string; username: string | null }>("select id, username from public.get_platform_users()")).rows;
    expect(users.find((user) => user.id === robin)?.username).toBe("robin");
    expect(users.find((user) => user.id === ordinary)?.username).toBeNull();
  } finally {
    await db.close();
  }
});
