import { databaseTests, expect, type TestDatabase } from "./support/fixtures";

const test = databaseTests();

const lead = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
const kai = "00000000-0000-4000-8000-000000000003";
const robin = "00000000-0000-4000-8000-000000000004";
const outsider = "00000000-0000-4000-8000-000000000005";
const group = "00000000-0000-4000-8000-000000000010";
const contest = "00000000-0000-4000-8000-000000000020";
const picture = `${contest}/vote-image/00000000-0000-4000-8000-0000000000aa.jpg`;
const spare = `${contest}/vote-image/00000000-0000-4000-8000-0000000000bb.png`;
const flavours = ["Nougat", "Toffee", "Mint", "Orange"];
// A fixed, valid P-256 public key: generating keys per test is slow.
const p256dh = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const authSecret = Buffer.alloc(16, 1).toString("base64url");

/** Two admins, two members and a chocolate box with four flavours. */
async function seed(db: TestDatabase, status = "voting") {
  await db.exec(`
    insert into auth.users(id,email) values ('${lead}','lead@example.com'),('${second}','second@example.com'),
      ('${kai}','kai@example.com'),('${robin}','robin@example.com'),('${outsider}','outsider@example.com');
    insert into public.groups(id,name,created_by) values ('${group}','Tasting club','${lead}');
    insert into public.group_members values ('${group}','${lead}','admin'),('${group}','${second}','admin'),
      ('${group}','${kai}','member'),('${group}','${robin}','member');
    insert into public.competitions(id,group_id,name,event_type,status,submission_type,vote_image_key)
      values ('${contest}','${group}','Best chocolate','remote','${status}','vote_only','${picture}');
    insert into public.categories(competition_id,name,max_score) values ('${contest}','Favourites',3);
    insert into public.entries(competition_id,title,random_number) values
      ${flavours.map((title, index) => `('${contest}','${title}',${index + 1})`).join(",")};
    insert into storage.objects(bucket_id,name) values ('competition-submissions','${picture}');
  `);
}

const save = (db: TestDatabase, id: string | null, options: string[] = flavours) =>
  db.query<{ id: string }>("select public.save_vote_only_draft($1,$2,'Best chocolate','remote',null,array(select jsonb_array_elements_text($3::jsonb))) id",
    [id, group, JSON.stringify(options)]);
const favourites = (db: TestDatabase, ...numbers: number[]) =>
  db.query(`select public.save_favourites($1, array[${numbers.join(",")}]::bigint[])`, [contest]);
const move = (db: TestDatabase, status: string) =>
  db.query("select public.transition_competition($1,$2)", [contest, status]);
const status = async (db: TestDatabase) =>
  (await db.query<{ status: string }>("select status from public.competitions where id = $1", [contest])).rows[0]?.status;
const options = async (db: TestDatabase) =>
  (await db.query<{ title: string; choice: number | null }>("select * from public.get_vote_options($1)", [contest])).rows;

test("a draft keeps its options in the given order and its picture when saved again", async ({ db }) => {
  await seed(db, "draft");
  await db.as(lead);
  await save(db, contest, ["Toffee", " Mint ", "Nougat"]);
  expect((await options(db)).map((option) => option.title)).toEqual(["Toffee", "Mint", "Nougat"]);
  expect((await db.query("select submission_type, vote_image_key from public.competitions")).rows)
    .toEqual([{ submission_type: "vote_only", vote_image_key: picture }]);
});

test("a draft needs at least two different options", async ({ db }) => {
  await seed(db, "draft");
  await db.as(lead);
  await expect(save(db, null, ["Mint"])).rejects.toThrow("Add 2 to 50 options");
  await expect(save(db, null, ["Mint", "mint "])).rejects.toThrow("Option names must be unique");
  await expect(save(db, null, ["Mint", " "])).rejects.toThrow("1 to 100 characters");
});

test("members cannot save a vote-only draft", async ({ db }) => {
  await seed(db, "draft");
  await db.as(kai);
  await expect(save(db, null)).rejects.toThrow("administrator access required");
});

test("changing a draft to another format drops the options and the picture", async ({ db }) => {
  await seed(db, "draft");
  await db.as(lead);
  await db.query(`select public.save_draft_competition($1,$2,'Photos','remote',now() + interval '1 day',null,
    '[{"name":"Taste","max_score":5}]', null, null, true)`, [contest, group]);
  await db.owner();
  expect((await db.query("select submission_type, vote_image_key, (select count(*)::int from public.entries) entries from public.competitions")).rows)
    .toEqual([{ submission_type: "photo", vote_image_key: null, entries: 0 }]);
});

test("a draft with members' entries cannot become vote-only", async ({ db }) => {
  await seed(db, "draft");
  await db.exec(`update public.competitions set submission_type = 'text';
    insert into public.entries(competition_id,creator_id,title) values ('${contest}','${kai}','Mine')`);
  await db.as(lead);
  await expect(save(db, contest)).rejects.toThrow("cannot become vote-only");
});

test("voting opens straight from the draft, once there is a picture", async ({ db }) => {
  await seed(db, "draft");
  await db.exec("update public.competitions set vote_image_key = null");
  await db.as(lead);
  await expect(move(db, "submission")).rejects.toThrow("Invalid competition status transition");
  await expect(move(db, "voting")).rejects.toThrow("Add a picture");
  await db.query("select public.set_competition_vote_image($1,$2)", [contest, picture]);
  await move(db, "voting");
  expect(await status(db)).toBe("voting");
  expect((await options(db)).map((option) => option.title)).toEqual(flavours);
});

test("only admins open voting", async ({ db }) => {
  await seed(db, "draft");
  await db.as(kai);
  await expect(move(db, "voting")).rejects.toThrow("administrator access required");
});

test("starting with email opens voting and says so", async ({ db }) => {
  await seed(db, "draft");
  await db.as(lead);
  expect((await db.query("select public.start_competition($1,true) status", [contest])).rows).toEqual([{ status: "voting" }]);
  await db.as("", "service_role");
  const { payload } = (await db.query<{ payload: { text: string } }>(
    "select * from public.claim_competition_start_email($1,'a@example.com','https://jury.example')", [contest])).rows[0];
  expect(payload.text).toContain("on alkanut. Äänestys on nyt avoinna.\n\nhttps://jury.example/competition/");
});

test("voting returns to draft only before the first vote", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  await move(db, "draft");
  await move(db, "voting");
  await favourites(db, 1, 2, 3);
  await expect(move(db, "draft")).rejects.toThrow("after someone has voted");
});

test("a member votes without choosing a role and can change the vote", async ({ db }) => {
  await seed(db);
  await db.as(kai);
  await favourites(db, 3, 1, 2);
  expect((await options(db)).map((option) => option.choice)).toEqual([2, 3, 1, null]);
  await favourites(db, 1, 4, 3);
  expect((await options(db)).map((option) => option.choice)).toEqual([1, null, 3, 2]);
  expect((await db.query("select role from public.competition_participants")).rows).toEqual([{ role: "audience" }]);
});

test("a vote is three different options that exist", async ({ db }) => {
  await seed(db);
  await db.as(kai);
  await expect(favourites(db, 1, 2)).rejects.toThrow("Choose 3 different options");
  await expect(favourites(db, 1, 2, 2)).rejects.toThrow("Choose 3 different options");
  await expect(favourites(db, 1, 2, 9)).rejects.toThrow("Choose 3 different options");
  await expect(favourites(db, 1, 2, 3, 3)).rejects.toThrow("Choose 3 different options");
});

test("with three options two are chosen", async ({ db }) => {
  await seed(db);
  await db.exec("delete from public.entries where random_number = 4");
  await db.as(kai);
  await favourites(db, 2, 1);
  expect((await options(db)).map((option) => option.choice)).toEqual([2, 1, null]);
});

test("outsiders and late voters cannot vote", async ({ db }) => {
  await seed(db);
  await db.as(outsider);
  await expect(favourites(db, 1, 2, 3)).rejects.toThrow("access denied");
  await expect(options(db)).rejects.toThrow("Voting is not open");
  await db.owner();
  await db.exec("update public.competitions set voting_deadline = now() - interval '1 minute'");
  await db.as(kai);
  await expect(favourites(db, 1, 2, 3)).rejects.toThrow("Voting is not open");
});

test("other ways to take part or score are closed", async ({ db }) => {
  await seed(db);
  await db.as(kai);
  await expect(db.query("select public.join_competition($1,'participant')", [contest])).rejects.toThrow("Everyone votes");
  await db.query("select public.join_competition($1,'audience')", [contest]);
  await expect(db.query("select public.save_ballot($1,1,'[]')", [contest])).rejects.toThrow("Choose your favourites instead");
});

test("every member counts as a voter, and voting is their next step until they have voted", async ({ db }) => {
  await seed(db);
  await db.as(kai);
  const next = async () => (await db.query("select action from public.get_my_competition_actions()")).rows;
  expect(await next()).toEqual([{ action: "vote" }]);
  await favourites(db, 1, 2, 3);
  expect(await next()).toEqual([]);
  await db.owner();
  expect((await db.query("select * from public.competition_participation_counts($1)", [contest])).rows).toEqual([
    { joined_count: 1, participant_count: 0, submitted_count: 0, complete_ballot_count: 1, eligible_voter_count: 4 }]);
  expect((await db.query<{ user_id: string }>("select user_id from public.competition_reminder_recipients($1,$2) order by 1", [contest, lead])).rows
    .map((row) => row.user_id)).toEqual([second, robin]);
});

test("a first vote is news to the admins, a changed one is not", async ({ db }) => {
  await seed(db);
  await db.exec(`insert into public.web_push_subscriptions(user_id,endpoint,p256dh,auth,locale)
    values ('${lead}','https://fcm.googleapis.com/fcm/send/lead','${p256dh}','${authSecret}','fi')`);
  const news = async () => {
    await db.owner();
    return (await db.query("select kind, event_count from public.group_admin_push_queue where event_count > 0")).rows;
  };
  await db.as(kai);
  await favourites(db, 1, 2, 3);
  expect(await news()).toEqual([{ kind: "vote", event_count: 1 }]);
  await db.as(kai);
  await favourites(db, 4, 1, 2);
  expect(await news()).toEqual([{ kind: "vote", event_count: 1 }]);
});

test("options are not announced as new entries", async ({ db }) => {
  await seed(db, "draft");
  await db.exec(`insert into public.web_push_subscriptions(user_id,endpoint,p256dh,auth,locale)
    values ('${second}','https://fcm.googleapis.com/fcm/send/second','${p256dh}','${authSecret}','fi')`);
  await db.as(lead);
  await save(db, contest);
  await db.owner();
  expect((await db.query("select kind from public.group_admin_push_queue")).rows).toEqual([]);
});

test("results rank options by points and publish those without votes last", async ({ db }) => {
  await seed(db);
  await db.as(kai);
  await favourites(db, 1, 2, 3);
  await db.as(lead);
  await favourites(db, 2, 1, 3);
  await db.as(robin);
  await favourites(db, 2, 3, 1);
  await db.as(lead);
  await move(db, "review_pending");
  // Totals 6, 8, 4 and 0 of 18 points.
  const expected = [
    { rank: 1, title: "Toffee", score: "44.4444", vote_count: 3 },
    { rank: 2, title: "Nougat", score: "33.3333", vote_count: 3 },
    { rank: 3, title: "Mint", score: "22.2222", vote_count: 3 },
    { rank: 4, title: "Orange", score: "0.0000", vote_count: 0 },
  ];
  expect((await db.query("select rank, title, score, vote_count from public.get_admin_review_results($1)", [contest])).rows).toEqual(expected);
  await db.query("select public.publish_competition_results($1)", [contest]);
  expect((await db.query("select rank, title, score, vote_count from public.get_published_competition_results($1)", [contest])).rows).toEqual(expected);
  // Members see the shares but not how many voted, and nobody owns the win.
  await db.as(kai);
  expect((await db.query("select distinct vote_count, creator_id from public.get_published_competition_results($1)", [contest])).rows)
    .toEqual([{ vote_count: null, creator_id: null }]);
});

test("results need at least one vote", async ({ db }) => {
  await seed(db, "review_pending");
  await db.as(lead);
  await expect(db.query("select public.publish_competition_results($1)", [contest])).rejects.toThrow("At least one vote");
});

test("reopened voting keeps the votes on the same options", async ({ db }) => {
  await seed(db);
  await db.as(lead);
  await favourites(db, 4, 1, 2);
  await move(db, "review_pending");
  await move(db, "voting");
  expect((await options(db)).map((option) => [option.title, option.choice]))
    .toEqual([["Nougat", 2], ["Toffee", 3], ["Mint", null], ["Orange", 1]]);
});

test("only admins of a draft upload its picture", async ({ db }) => {
  await seed(db, "draft");
  const upload = (name: string) => db.query("insert into storage.objects(bucket_id,name) values ('competition-submissions',$1)", [name]);
  await db.as(kai);
  await expect(upload(spare)).rejects.toThrow("row-level security");
  await db.as(lead);
  await upload(spare);
  await expect(upload(`${contest}/vote-image/picture.svg`)).rejects.toThrow("row-level security");
  await db.query("select public.set_competition_vote_image($1,$2)", [contest, spare]);
  await db.query("delete from storage.objects");
  // The picture in use stays; the replaced one is cleaned up.
  expect((await db.query("select name from storage.objects")).rows).toEqual([{ name: spare }]);
  await db.owner();
  await db.exec("update public.competitions set status = 'voting'");
  await db.as(lead);
  await expect(upload(picture)).rejects.toThrow("row-level security");
});

test("members see the picture once voting has opened, outsiders never", async ({ db }) => {
  await seed(db, "draft");
  const seen = async (user: string) => {
    await db.as(user);
    return (await db.query("select name from storage.objects")).rows.length;
  };
  expect(await seen(kai)).toBe(0);
  await db.owner();
  await db.exec("update public.competitions set status = 'voting'");
  expect(await seen(kai)).toBe(1);
  expect(await seen(outsider)).toBe(0);
  await db.owner();
  await db.exec("update public.competitions set status = 'results_published'");
  expect(await seen(kai)).toBe(1);
});

test("deleting the uploader's account keeps the competition's picture", async ({ db }) => {
  await seed(db);
  await db.exec(`update storage.objects set owner_id = '${lead}';
    insert into storage.objects(bucket_id,name,owner_id) values ('competition-submissions','${spare}','${lead}')`);
  await db.as(lead);
  expect((await db.query("select * from public.get_account_deletion_media($1)", [lead])).rows).toEqual([{ name: spare }]);
});

test("a picture whose uploader is deleting their account cannot be put to use", async ({ db }) => {
  await seed(db, "draft");
  await db.exec(`insert into storage.objects(bucket_id,name,owner_id) values ('competition-submissions','${spare}','${second}');
    insert into public.account_deletion_requests values ('${second}')`);
  await db.as(lead);
  await expect(db.query("select public.set_competition_vote_image($1,$2)", [contest, spare])).rejects.toThrow("not been uploaded");
});

test("a member's vote on a draft fails as on an unknown competition", async ({ db }) => {
  await seed(db, "draft");
  await db.as(kai);
  await expect(favourites(db, 1, 2, 3)).rejects.toThrow("Competition not found or access denied");
});

test("an option cannot be disqualified", async ({ db }) => {
  await seed(db);
  await expect(db.query("update public.entries set is_disqualified = true")).rejects.toThrow("entries_options_not_disqualified");
});
