import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const admin = "00000000-0000-4000-8000-000000000001";
const group = "00000000-0000-4000-8000-000000000010";
const removed = "00000000-0000-4000-8000-000000000020";
const kept = "00000000-0000-4000-8000-000000000021";
const entry = "00000000-0000-4000-8000-000000000030";
const photo = `${removed}/${entry}/photo.jpg`;
const picture = `${removed}/vote-image/picture.jpg`;
const keptPhoto = `${kept}/${entry}/photo.jpg`;

async function seed(db: TestDatabase) {
  await db.exec(`
    insert into auth.users(id,email) values ('${admin}','admin@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Club','${admin}');
    insert into public.group_members values ('${group}','${admin}','admin');
    insert into public.competitions(id,group_id,name,event_type) values
      ('${removed}','${group}','Removed','live'),('${kept}','${group}','Kept','live');
    insert into storage.objects(bucket_id,name) values
      ('competition-submissions','${photo}'),('competition-submissions','${picture}'),
      ('competition-submissions','${keptPhoto}'),('competition-submissions','unlinked/photo.jpg');
  `);
}

async function leftBehind(db: TestDatabase) {
  await db.as(admin, "service_role");
  return (await db.query<{ name: string }>("select * from public.get_deleted_competition_media()")).rows.map((row) => row.name);
}

test("files of existing competitions are never listed", async ({ db }) => {
  await seed(db);
  expect(await leftBehind(db)).toEqual([]);
});

test("deleting a competition lists its entry photos and vote picture only", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await db.query("select public.delete_competition($1)", [removed]);
  expect(await leftBehind(db)).toEqual([photo, picture]);
});

test("deleting a group lists the files of all its competitions", async ({ db }) => {
  await seed(db);
  await db.as(admin);
  await db.query("select public.delete_group($1)", [group]);
  expect(await leftBehind(db)).toEqual([photo, picture, keptPhoto]);
});

test("users cannot list the files of deleted competitions", async ({ db }) => {
  await seed(db);
  for (const role of ["authenticated", "anon"] as const) {
    await db.as(admin, role);
    await expect(db.query("select * from public.get_deleted_competition_media()")).rejects.toThrow("permission denied");
  }
});
