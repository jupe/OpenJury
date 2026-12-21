import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/*
 * Decides which CI jobs a change needs (docs/ci-cd.md › Change-aware CI).
 *
 * Pull requests run only the jobs their changed paths can affect. Every other
 * event (main pushes, the merge queue, manual runs) runs everything, and so
 * does any path no rule recognizes: an unknown file can never skip a check.
 *
 * Jobs: static (lint, type check), unit (tests/unit), deploy (deployment
 * configuration), and ui: the production image build plus browser tests, at
 * one of these levels, each including the previous:
 *   smoke     Chromium: tests/application.spec.ts (smoke and in-browser demo)
 *             plus any browser spec the change touches.
 *   chromium  Chromium: every browser spec.
 *   all       Chromium, Android and iPhone projects: for UI and layout changes.
 *
 * The selected browser tests are split into parallel CI jobs (browserShards),
 * which all test the same production image.
 */

export const UI_LEVELS = ["none", "smoke", "chromium", "all"];
const SMOKE_SPECS = ["tests/application.spec.ts"];

const everything = { static: true, unit: true, deploy: true, ui: "all" };

// First match wins, so specific paths come before the directories holding them.
export const RULES = [
  { name: "documentation", match: (f) => /^[^/]+\.md$/.test(f) || /^docs\/.+\.md$/.test(f) || f === "LICENSE", jobs: {} },
  // CI itself and shared dependencies: a change here can break any job.
  { name: "CI definition", match: (f) => f === ".github/workflows/ci.yml" || f.startsWith(".github/actions/")
      || f === ".github/scripts/ci-select.mjs", jobs: everything },
  { name: "dependencies and toolchain", match: (f) => ["package.json", "package-lock.json", ".nvmrc",
      "Dockerfile.ci", "Dockerfile.ci.dockerignore"].includes(f), jobs: everything },
  { name: "deployment", match: (f) => f.startsWith("deploy/"), jobs: { deploy: true, unit: true } },
  { name: "other automation", match: (f) => f.startsWith(".github/"), jobs: { unit: true, static: true } },
  { name: "unit tests", match: (f) => f.startsWith("tests/unit/") || f === "playwright.unit.config.ts",
      jobs: { unit: true, static: true } },
  { name: "SQL tests", match: (f) => f.startsWith("supabase/tests/"), jobs: { unit: true } },
  { name: "browser spec", match: (f) => /^tests\/[^/]+\.spec\.[jt]s$/.test(f), jobs: { static: true, ui: "smoke" }, spec: true },
  // Unit tests too: they check that browserShards() names every project it lists.
  { name: "browser test configuration", match: (f) => f === "playwright.config.ts",
      jobs: { static: true, unit: true, ui: "all" } },
  { name: "browser test setup", match: (f) => f.startsWith("tests/"), jobs: { static: true, ui: "all" } },
  { name: "database schema", match: (f) => f.startsWith("supabase/migrations/") || f.startsWith("lib/demo/"),
      jobs: { static: true, unit: true, ui: "smoke" } },
  { name: "user interface", match: (f) => /^(app|components)\//.test(f) || f.startsWith("public/")
      || f.endsWith(".css") || f === "postcss.config.mjs", jobs: { static: true, unit: true, ui: "all" } },
  { name: "server and shared code", match: (f) => f.startsWith("lib/") || f === "middleware.ts" || f === "proxy.ts",
      jobs: { static: true, unit: true, ui: "chromium" } },
  { name: "build configuration", match: (f) => ["next.config.ts", "tsconfig.json", "Dockerfile", ".dockerignore"].includes(f),
      jobs: { static: true, unit: true, ui: "chromium" } },
  { name: "lint configuration", match: (f) => f === "eslint.config.mjs", jobs: { static: true } },
  { name: "repository metadata", match: (f) => [".gitignore", ".gitattributes", ".editorconfig"].includes(f), jobs: {} },
];

const UNKNOWN = { name: "unrecognized path (runs everything)", jobs: everything };

/** The jobs to run for these changed paths. `exists` filters deleted specs. */
export function selectJobs({ eventName, files }, exists = existsSync) {
  if (eventName !== "pull_request") {
    return { ...everything, specs: [], reasons: [{ rule: `${eventName || "unknown"} event (runs everything)`, files: [] }] };
  }
  const selection = { static: false, unit: false, deploy: false, ui: "none", specs: [] };
  const reasons = new Map();
  for (const file of files) {
    const rule = RULES.find((candidate) => candidate.match(file)) ?? UNKNOWN;
    reasons.set(rule.name, [...(reasons.get(rule.name) ?? []), file]);
    for (const job of ["static", "unit", "deploy"]) selection[job] ||= !!rule.jobs[job];
    if (UI_LEVELS.indexOf(rule.jobs.ui ?? "none") > UI_LEVELS.indexOf(selection.ui)) selection.ui = rule.jobs.ui;
    if (rule.spec && exists(file)) selection.specs.push(file);
  }
  return { ...selection, reasons: [...reasons].map(([rule, matched]) => ({ rule, files: matched })) };
}

/**
 * Playwright arguments for the selected browser tests. Paths come from the
 * pull request, so only plain spec names already matched by a rule pass.
 */
export function playwrightArgs({ ui, specs }) {
  if (ui === "all") return [];
  if (ui === "chromium") return ["--project=chromium"];
  if (ui !== "smoke") throw new Error(`No browser tests for UI level ${ui}`);
  const selected = [...new Set([...SMOKE_SPECS, ...specs])];
  if (!selected.every((spec) => /^tests\/[A-Za-z0-9._-]+\.spec\.[jt]s$/.test(spec))) throw new Error("Unexpected spec path");
  return ["--project=chromium", ...selected];
}

// Projects of playwright.config.ts other than Chromium; a test keeps this in step.
export const MOBILE_PROJECTS = ["android", "iphone"];

/**
 * Parallel browser test jobs for the selection, each a share of its tests.
 * Chromium runs about twice as many tests as the phones together, and the
 * iPhone's WebKit takes about twice as long per test, so each half gets two
 * shards of roughly equal length. `budget` is each job's soft time budget in
 * seconds (docs/ci-cd.md).
 */
export function browserShards(selection) {
  const args = playwrightArgs(selection);
  const split = (name, base, count, budget) => Array.from({ length: count }, (_, index) => ({
    id: count > 1 ? `${name}-${index + 1}` : name,
    name: count > 1 ? `${name} ${index + 1}/${count}` : name,
    args: count > 1 ? [...base, `--shard=${index + 1}/${count}`] : base,
    budget,
  }));
  if (selection.ui === "all") {
    return [...split("chromium", ["--project=chromium"], 2, 90),
      ...split("mobile", MOBILE_PROJECTS.map((project) => `--project=${project}`), 2, 90)];
  }
  if (selection.ui === "chromium") return split("chromium", args, 2, 90);
  // Smoke alone is a few dozen tests; changed specs can add over a hundred.
  return split("smoke", args, selection.specs.length ? 2 : 1, 150);
}

/** Changed paths between two full revisions, both sides of every rename included. */
export function changedFiles({ baseSha, headSha }, git = execFileSync) {
  if (![baseSha, headSha].every((sha) => /^[a-f0-9]{40}$/.test(sha || ""))) {
    throw new Error("Missing or invalid comparison revision");
  }
  // Disable rename detection so moving code into documentation still runs CI.
  return git("git", ["diff", "--name-only", "--no-renames", "-z", baseSha, headSha, "--"], { encoding: "utf8" })
    .split("\0").filter(Boolean);
}

/** A Markdown job summary that says what runs and why. */
export function summary(selection) {
  const yes = (value) => (value ? "✅ run" : "⏭️ skip");
  const jobs = selection.ui === "none" ? 0 : browserShards(selection).length;
  const ui = selection.ui === "none" ? "⏭️ skip" : `✅ ${selection.ui}`
    + (selection.ui === "smoke" ? ` (${playwrightArgs(selection).slice(1).join(", ")})` : "")
    + (jobs > 1 ? `, ${jobs} parallel jobs` : "");
  const lines = [
    "### CI selection", "",
    "| Job | Selected |", "| --- | --- |",
    `| Lint and type check | ${yes(selection.static)} |`,
    `| Unit tests | ${yes(selection.unit)} |`,
    `| Deployment configuration | ${yes(selection.deploy)} |`,
    `| Image build and browser tests | ${ui} |`,
    "", "| Rule | Changed paths |", "| --- | --- |",
  ];
  for (const { rule, files } of selection.reasons) {
    const shown = files.slice(0, 5).map((file) => `\`${file.replace(/[`|\n]/g, "?")}\``).join(", ");
    lines.push(`| ${rule} | ${shown}${files.length > 5 ? `, … ${files.length - 5} more` : ""} |`);
  }
  return `${lines.join("\n")}\n`;
}

// Locally: node .github/scripts/ci-select.mjs [base, default origin/main] [head, default HEAD]
// (Checked by name: the test runner loads this file without import.meta.)
if (/[\\/]ci-select\.mjs$/.test(process.argv[1] ?? "")) {
  const revision = (ref) => execFileSync("git", ["rev-parse", ref], { encoding: "utf8" }).trim();
  const baseSha = revision(execFileSync("git", ["merge-base", process.argv[2] || "origin/main", process.argv[3] || "HEAD"],
    { encoding: "utf8" }).trim());
  const selection = selectJobs({ eventName: "pull_request", files: changedFiles({ baseSha, headSha: revision(process.argv[3] || "HEAD") }) });
  process.stdout.write(summary(selection));
  if (selection.ui !== "none") {
    for (const shard of browserShards(selection)) process.stdout.write(`\nnpx playwright test ${shard.args.join(" ")}`);
    process.stdout.write("\n");
  }
}
