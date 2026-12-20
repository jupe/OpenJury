import { readdirSync, readFileSync } from "node:fs";
import { databaseTests } from "./support/fixtures";

const test = databaseTests();

// Every psql scenario in supabase/tests runs as its own test, so a new file is
// picked up without touching this spec. Each file wraps itself in
// begin/rollback for psql; here it runs inside the test's own transaction,
// which the fixture rolls back.
const directory = "supabase/tests";
const scripts = readdirSync(directory).filter((name) => name.endsWith(".sql")).sort();

function scenario(name: string) {
  const sql = readFileSync(`${directory}/${name}`, "utf8");
  const body = /^((?:--[^\n]*\n)*)begin;\n([\s\S]*)\nrollback;\s*$/.exec(sql);
  if (!body) throw new Error(`${directory}/${name} must start with "begin;" (after comments) and end with "rollback;"`);
  return body[1] + body[2];
}

test("every SQL scenario is picked up", async () => {
  if (!scripts.length) throw new Error(`No SQL scenarios found in ${directory}`);
});

// Measured warm at 10-60 ms locally (participant_voting, competition_setup,
// admin_review_and_publication and transactional_lifecycle are the slowest).
const budget = { type: "budget", description: "100ms: replays a whole psql scenario file, up to 600 lines of checks" };

for (const name of scripts) {
  const sql = scenario(name);
  test(`${directory}/${name}`, { annotation: budget }, async ({ db }) => {
    await db.exec(sql);
  });
}
