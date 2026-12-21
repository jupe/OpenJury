import { expect, test } from "@playwright/test";
import type { FullResult, TestCase, TestResult } from "@playwright/test/reporter";
import DurationBudgetReporter, { budgetFactor, budgetOf, DEFAULT_BUDGET_MS, limitsOf } from "./support/duration-budget";

const testCase = (title: string, annotations: TestCase["annotations"] = []) =>
  ({ annotations, titlePath: () => ["", "file.spec.ts", title] }) as unknown as TestCase;
const result = (duration: number, status: TestResult["status"] = "passed") => ({ duration, status }) as TestResult;

function run(timings: [number, TestCase["annotations"]?, TestResult["status"]?][], status: FullResult["status"] = "passed") {
  const previous = { ...process.env };
  const log = console.log;
  const lines: string[] = [];
  process.env.UNIT_BUDGET_FACTOR = "2";
  delete process.env.GITHUB_ACTIONS;
  console.log = (line: string) => { lines.push(line); };
  try {
    const reporter = new DurationBudgetReporter();
    timings.forEach(([duration, annotations, outcome], index) =>
      reporter.onTestEnd(testCase(`test ${index}`, annotations), result(duration, outcome)));
    return { outcome: reporter.onEnd({ status } as FullResult), output: lines.join("\n") };
  } finally {
    console.log = log;
    process.env = previous;
  }
}

test("tests get 10 ms unless an annotation gives a budget and a reason", () => {
  expect(DEFAULT_BUDGET_MS).toBe(10);
  expect(budgetOf(testCase("plain"))).toBe(10);
  expect(budgetOf(testCase("slow", [{ type: "budget", description: "50ms: spawns bash" }]))).toBe(50);
  for (const description of ["50ms", "50 ms:", "fast: 50ms", "50ms, fail: spawns bash", undefined]) {
    expect(() => budgetOf(testCase("bad", [{ type: "budget", description }]))).toThrow("<ms>ms: <reason>");
  }
});

test("a fixed failure limit is optional and must exceed the budget", () => {
  expect(limitsOf(testCase("plain"))).toEqual({ budget: 10 });
  expect(limitsOf(testCase("slow", [{ type: "budget", description: "50ms: spawns bash" }]))).toEqual({ budget: 50 });
  expect(limitsOf(testCase("spawn", [{ type: "budget", description: "50ms, fail 1000ms: spawns bash" }])))
    .toEqual({ budget: 50, failAt: 1000 });
  expect(() => limitsOf(testCase("bad", [{ type: "budget", description: "50ms, fail 50ms: spawns bash" }])))
    .toThrow("must exceed the budget");
});

test("the failure factor defaults to 5 in CI and 3 locally, and must be at least 1", () => {
  expect(budgetFactor({ CI: "true" })).toBe(5);
  expect(budgetFactor({})).toBe(3);
  expect(budgetFactor({ CI: "true", UNIT_BUDGET_FACTOR: "1.5" })).toBe(1.5);
  for (const value of ["0.5", "fast", "-1"]) expect(() => budgetFactor({ UNIT_BUDGET_FACTOR: value })).toThrow("at least 1");
});

test("slow tests are reported and fail the run only above budget × factor", async () => {
  const within = run([[4], [15], [90, [{ type: "budget", description: "100ms: drives a real limit" }]]]);
  expect(await within.outcome).toBeUndefined();
  expect(within.output).toContain("3 tests, median 15 ms, max 90 ms; 1 over budget, 0 over their failure limit (budget × 2 unless fixed).");
  expect(within.output.indexOf("90 ms / 100 ms")).toBeLessThan(within.output.indexOf("15 ms / 10 ms"));
  const over = run([[4], [21]]);
  expect(await over.outcome).toEqual({ status: "failed" });
  expect(over.output).toContain("1 unit test(s) exceeded their failure limit (budget × 2 unless fixed):");
  expect(over.output).toContain("21 ms > 20 ms");
});

test("a fixed failure limit replaces budget × factor but still warns above the budget", async () => {
  const spawn = [{ type: "budget", description: "50ms, fail 1000ms: spawns bash" }];
  // 361 ms is far over 50 ms × 2, but within the fixed limit: reported, not failed.
  const spike = run([[361, spawn]]);
  expect(await spike.outcome).toBeUndefined();
  expect(spike.output).toContain("1 over budget, 0 over their failure limit (budget × 2 unless fixed).");
  expect(spike.output).toContain("361 ms / 50 ms");
  const failed = run([[1001, spawn]]);
  expect(await failed.outcome).toEqual({ status: "failed" });
  // The fixed limit, not budget × factor, is what the failure reports.
  expect(failed.output).toContain("1001 ms > 1000 ms");
});

test("only passing runs are timed, and an already failing run stays failed", async () => {
  expect(await run([[500, [], "failed"], [3]]).outcome).toBeUndefined();
  expect(await run([[500]], "failed").outcome).toBeUndefined();
});
