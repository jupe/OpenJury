import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";

/**
 * Keeps unit tests fast. A unit test's duration is what Playwright reports for
 * it: its body, test-scoped fixtures, and beforeEach/afterEach hooks; worker
 * fixtures (such as the loaded database) and beforeAll/afterAll are excluded.
 *
 * - Over its budget (10 ms by default): reported as slow.
 * - Over budget × UNIT_BUDGET_FACTOR: the run fails. The default is 5 in CI,
 *   because the same suite's timings vary 2-3× between GitHub-hosted runs, and
 *   3 locally. Over-budget tests are annotated on the pull request either way.
 *
 * A test that cannot meet 10 ms must say why, with an annotation:
 *   test("…", { annotation: { type: "budget", description: "50ms: spawns bash" } }, …)
 *
 * A test whose time depends on the runner rather than on our code (starting a
 * process) may also give a fixed failure limit. It still warns above its
 * budget, so creep stays visible, but fails only above that limit:
 *   { type: "budget", description: "50ms, fail 1000ms: spawns bash" }
 */
export const DEFAULT_BUDGET_MS = 10;

/** A test's warning budget and, if it has one, its fixed failure limit in ms. */
export function limitsOf(test: Pick<TestCase, "annotations">): { budget: number; failAt?: number } {
  const annotation = test.annotations.find((entry) => entry.type === "budget");
  if (!annotation) return { budget: DEFAULT_BUDGET_MS };
  const match = /^(\d+)\s*ms(?:,\s*fail\s+(\d+)\s*ms)?:\s*\S/.exec(annotation.description ?? "");
  if (!match) {
    throw new Error(`Budget annotations need "<ms>ms: <reason>" or "<ms>ms, fail <ms>ms: <reason>", got "${annotation.description}"`);
  }
  const budget = Number(match[1]);
  const failAt = match[2] === undefined ? undefined : Number(match[2]);
  if (failAt !== undefined && failAt <= budget) throw new Error(`The failure limit must exceed the budget, got "${annotation.description}"`);
  return { budget, failAt };
}

export function budgetOf(test: Pick<TestCase, "annotations">) {
  return limitsOf(test).budget;
}

export function budgetFactor(env: Record<string, string | undefined> = process.env) {
  const factor = Number(env.UNIT_BUDGET_FACTOR || (env.CI ? 5 : 3));
  if (!Number.isFinite(factor) || factor < 1) throw new Error("UNIT_BUDGET_FACTOR must be a number of at least 1");
  return factor;
}

type Timing = { title: string; duration: number; budget: number; failAt: number };

export default class DurationBudgetReporter implements Reporter {
  private readonly timings: Timing[] = [];
  private readonly factor = budgetFactor();

  onTestEnd(test: TestCase, result: TestResult) {
    // Only passing runs say how fast a test is; failures are reported anyway.
    if (result.status !== "passed") return;
    const { budget, failAt } = limitsOf(test);
    this.timings.push({ title: test.titlePath().slice(1).join(" › "), duration: result.duration, budget, failAt: failAt ?? budget * this.factor });
  }

  async onEnd(result: FullResult) {
    const timings = [...this.timings].sort((a, b) => b.duration - a.duration);
    if (!timings.length) return;
    const sorted = timings.map(({ duration }) => duration).sort((a, b) => a - b);
    const slow = timings.filter(({ duration, budget }) => duration > budget);
    const failing = timings.filter(({ duration, failAt }) => duration > failAt);
    const lines = [
      `Unit test durations: ${timings.length} tests, median ${sorted[sorted.length >> 1]} ms, max ${sorted.at(-1)} ms; `
        + `${slow.length} over budget, ${failing.length} over their failure limit (budget × ${this.factor} unless fixed).`,
      "Slowest:",
      ...timings.slice(0, 10).map(({ title, duration, budget }) =>
        `  ${String(duration).padStart(5)} ms / ${budget} ms  ${title}`),
    ];
    console.log(`\n${lines.join("\n")}`);
    for (const { title, duration, budget, failAt } of slow) {
      const level = duration > failAt ? "error" : "warning";
      // GitHub annotations make budget problems visible on the pull request.
      if (process.env.GITHUB_ACTIONS) console.log(`::${level}::Unit test took ${duration} ms (budget ${budget} ms, fails above ${failAt} ms): ${title}`);
    }
    if (failing.length) {
      const limits = failing.map(({ title, duration, failAt }) => `  ${duration} ms > ${failAt} ms  ${title}`).join("\n");
      console.log(`\n${failing.length} unit test(s) exceeded their failure limit (budget × ${this.factor} unless fixed):\n${limits}\n`
        + "Make them faster (mock time and I/O, "
        + "use the shared database fixture), or annotate a justified budget. See AGENTS.md › Testing and CI speed.");
      if (result.status === "passed") return { status: "failed" as const };
    }
  }

  printsToStdio() {
    return true;
  }
}
