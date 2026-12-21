import { expect, test } from "@playwright/test";
import { browserShards, changedFiles, MOBILE_PROJECTS, playwrightArgs, selectJobs, summary } from "../../.github/scripts/ci-select.mjs";
import browserConfig from "../../playwright.config";

const sha = "a".repeat(40);
const exists = () => true;
const pr = (...files) => {
  const { reasons, ...jobs } = selectJobs({ eventName: "pull_request", files }, exists);
  expect(reasons.flatMap((reason) => reason.files).sort()).toEqual([...files].sort());
  return jobs;
};
const none = { static: false, unit: false, deploy: false, ui: "none", specs: [] };
const all = { static: true, unit: true, deploy: true, ui: "all", specs: [] };

test("main pushes, the merge queue and manual runs always run everything", () => {
  for (const eventName of ["push", "merge_group", "workflow_dispatch", "schedule", undefined]) {
    const { reasons, ...jobs } = selectJobs({ eventName, files: ["README.md"] });
    expect(jobs).toEqual(all);
    expect(reasons[0].rule).toContain("runs everything");
  }
});

test("documentation-only and empty pull requests run no build or tests", () => {
  expect(pr()).toEqual(none);
  expect(pr("README.md", "AGENTS.md", "docs/ci-cd.md", "docs/nested/guide.md", "LICENSE", ".gitignore")).toEqual(none);
});

test("CI definitions, dependencies and unrecognized paths run everything", () => {
  for (const file of [".github/workflows/ci.yml", ".github/actions/ci-images/action.yml", ".github/scripts/ci-select.mjs",
    "package.json", "package-lock.json", ".nvmrc", "Dockerfile.ci", "Dockerfile.ci.dockerignore",
    "unknown-file", ".env.example", "docs/example.js", "supabase/config.toml", "a\nb.js"]) {
    expect(pr("README.md", file), file).toEqual(all);
  }
});

test("user interface changes run every check and all three browser projects", () => {
  for (const file of ["app/page.tsx", "app/globals.css", "components/Button.tsx", "public/logo.svg", "postcss.config.mjs", "app/content.md"]) {
    expect(pr(file), file).toEqual({ ...none, static: true, unit: true, ui: "all" });
  }
});

test("server code and build configuration run checks, unit tests and Chromium", () => {
  for (const file of ["lib/supabase.ts", "lib/whats-new.json", "next.config.ts", "tsconfig.json", "Dockerfile", ".dockerignore"]) {
    expect(pr(file), file).toEqual({ ...none, static: true, unit: true, ui: "chromium" });
  }
});

test("schema changes run database unit tests and the demo smoke tests", () => {
  for (const file of ["supabase/migrations/01_initial_schema.sql", "lib/demo/supabaseShim.sql"]) {
    expect(pr(file), file).toEqual({ ...none, static: true, unit: true, ui: "smoke" });
  }
  expect(pr("supabase/tests/group_access.sql")).toEqual({ ...none, unit: true });
});

test("deployment and automation changes run their checks without building the app", () => {
  expect(pr("deploy/compose.yml", "deploy/proxmox/vm.sh")).toEqual({ ...none, unit: true, deploy: true });
  expect(pr(".github/workflows/release.yml", ".github/scripts/minor-pr.mjs", ".github/dependabot.yml"))
    .toEqual({ ...none, static: true, unit: true });
  expect(pr("eslint.config.mjs")).toEqual({ ...none, static: true });
});

test("test-only changes run the changed browser specs plus smoke tests, or only unit tests", () => {
  expect(pr("tests/unit/runtime-config.spec.ts", "tests/unit/support/fixtures.ts", "playwright.unit.config.ts"))
    .toEqual({ ...none, static: true, unit: true });
  const specs = pr("tests/auth-groups.spec.ts", "tests/account-management.spec.ts");
  expect(specs).toEqual({ ...none, static: true, ui: "smoke", specs: ["tests/auth-groups.spec.ts", "tests/account-management.spec.ts"] });
  expect(playwrightArgs(specs)).toEqual(["--project=chromium", "tests/application.spec.ts",
    "tests/auth-groups.spec.ts", "tests/account-management.spec.ts"]);
  // Shared browser-test setup can affect every spec and project.
  expect(pr("tests/helpers.ts")).toEqual({ ...none, static: true, ui: "all" });
  // The browser configuration also runs the unit test that keeps its project list
  // in step with browserShards(), so a new project cannot pass a PR untested.
  expect(pr("playwright.config.ts")).toEqual({ ...none, static: true, unit: true, ui: "all" });
});

test("the broadest selection wins, and deleted specs are not run", () => {
  expect(pr("tests/auth-groups.spec.ts", "lib/x.ts", "deploy/stack.sh"))
    .toEqual({ static: true, unit: true, deploy: true, ui: "chromium", specs: ["tests/auth-groups.spec.ts"] });
  expect(selectJobs({ eventName: "pull_request", files: ["tests/gone.spec.ts"] }, () => false).specs).toEqual([]);
});

test("Playwright arguments use project and spec selection, never raw paths", () => {
  expect(playwrightArgs({ ui: "all", specs: [] })).toEqual([]);
  expect(playwrightArgs({ ui: "chromium", specs: [] })).toEqual(["--project=chromium"]);
  expect(playwrightArgs({ ui: "smoke", specs: [] })).toEqual(["--project=chromium", "tests/application.spec.ts"]);
  expect(() => playwrightArgs({ ui: "smoke", specs: ["tests/x.spec.ts --grep=."] })).toThrow("Unexpected spec path");
  expect(() => playwrightArgs({ ui: "none", specs: [] })).toThrow();
});

test("browser tests split into parallel jobs that together run the whole selection once", () => {
  const shards = (selection) => browserShards(selection).map(({ id, name, args, budget }) => [id, name, args.join(" "), budget]);
  expect(shards({ ui: "all", specs: [] })).toEqual([
    ["chromium-1", "chromium 1/2", "--project=chromium --shard=1/2", 90],
    ["chromium-2", "chromium 2/2", "--project=chromium --shard=2/2", 90],
    ["mobile-1", "mobile 1/2", "--project=android --project=iphone --shard=1/2", 90],
    ["mobile-2", "mobile 2/2", "--project=android --project=iphone --shard=2/2", 90],
  ]);
  expect(shards({ ui: "chromium", specs: [] })).toEqual([
    ["chromium-1", "chromium 1/2", "--project=chromium --shard=1/2", 90],
    ["chromium-2", "chromium 2/2", "--project=chromium --shard=2/2", 90],
  ]);
  expect(shards({ ui: "smoke", specs: [] })).toEqual([["smoke", "smoke", "--project=chromium tests/application.spec.ts", 150]]);
  expect(shards({ ui: "smoke", specs: ["tests/auth-groups.spec.ts"] })).toEqual([1, 2].map((index) => [
    `smoke-${index}`, `smoke ${index}/2`, `--project=chromium tests/application.spec.ts tests/auth-groups.spec.ts --shard=${index}/2`, 150,
  ]));
  expect(() => browserShards({ ui: "none", specs: [] })).toThrow();
  // "all" names its projects, so a project added to playwright.config.ts must be added here too.
  expect(browserConfig.projects.map((project) => project.name).sort()).toEqual(["chromium", ...MOBILE_PROJECTS].sort());
  // Shard ids name each job's report artifact, so they must be unique and plain.
  for (const ui of ["smoke", "chromium", "all"]) {
    const ids = browserShards({ ui, specs: ["tests/a.spec.ts"] }).map((shard) => shard.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^[a-z0-9-]+$/.test(id))).toBe(true);
  }
});

test("the job summary lists every job and why, escaping path names", () => {
  const text = summary(selectJobs({ eventName: "pull_request", files: ["docs/a.md", "lib/a|b`.ts"] }, exists));
  expect(text).toContain("| Lint and type check | ✅ run |");
  expect(text).toContain("| Deployment configuration | ⏭️ skip |");
  expect(text).toContain("| Image build and browser tests | ✅ chromium, 2 parallel jobs |");
  expect(summary(selectJobs({ eventName: "pull_request", files: ["supabase/migrations/1.sql"] }, exists)))
    .toContain("| Image build and browser tests | ✅ smoke (tests/application.spec.ts) |");
  expect(text).toContain("| server and shared code | `lib/a?b?.ts` |");
  expect(summary(selectJobs({ eventName: "pull_request", files: Array.from({ length: 7 }, (_, i) => `docs/${i}.md`) })))
    .toContain("… 2 more");
});

test("CI compares full revisions with NUL-separated paths and both sides of renames", () => {
  const git = (command, args, options) => {
    expect(command).toBe("git");
    expect(args).toEqual(["diff", "--name-only", "--no-renames", "-z", "b".repeat(40), sha, "--"]);
    expect(options).toEqual({ encoding: "utf8" });
    return "app/page.tsx\0docs/page.md\0";
  };
  expect(changedFiles({ baseSha: "b".repeat(40), headSha: sha }, git)).toEqual(["app/page.tsx", "docs/page.md"]);
  for (const revisions of [{}, { baseSha: "main", headSha: sha }, { baseSha: sha, headSha: "" }]) {
    expect(() => changedFiles(revisions, git)).toThrow("comparison revision");
  }
  expect(() => changedFiles({ baseSha: sha, headSha: sha }, () => { throw new Error("Comparison unavailable"); }))
    .toThrow("Comparison unavailable");
});
