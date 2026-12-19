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
 */
export const DEFAULT_BUDGET_MS = 10;

export function budgetOf(test: Pick<TestCase, "annotations">) {
  const annotation = test.annotations.find((entry) => entry.type === "budget");
  if (!annotation) return DEFAULT_BUDGET_MS;
  const match = /^(\d+)\s*ms:\s*\S/.exec(annotation.description ?? "");
  if (!match) throw new Error(`Budget annotations need "<ms>ms: <reason>", got "${annotation.description}"`);
  return Number(match[1]);
}

export function budgetFactor(env: Record<string, string | undefined> = process.env) {
  const factor = Number(env.UNIT_BUDGET_FACTOR || (env.CI ? 5 : 3));
  if (!Number.isFinite(factor) || factor < 1) throw new Error("UNIT_BUDGET_FACTOR must be a number of at least 1");
  return factor;
}

type Timing = { title: string; duration: number; budget: number };

export default class DurationBudgetReporter implements Reporter {
  private readonly timings: Timing[] = [];
  private readonly factor = budgetFactor();

  onTestEnd(test: TestCase, result: TestResult) {
    // Only passing runs say how fast a test is; failures are reported anyway.
    if (result.status !== "passed") return;
    this.timings.push({ title: test.titlePath().slice(1).join(" › "), duration: result.duration, budget: budgetOf(test) });
  }

  async onEnd(result: FullResult) {
    const timings = [...this.timings].sort((a, b) => b.duration - a.duration);
    if (!timings.length) return;
    const sorted = timings.map(({ duration }) => duration).sort((a, b) => a - b);
    const slow = timings.filter(({ duration, budget }) => duration > budget);
    const failing = timings.filter(({ duration, budget }) => duration > budget * this.factor);
    const lines = [
      `Unit test durations: ${timings.length} tests, median ${sorted[sorted.length >> 1]} ms, max ${sorted.at(-1)} ms; `
        + `${slow.length} over budget, ${failing.length} over budget × ${this.factor}.`,
      "Slowest:",
      ...timings.slice(0, 10).map(({ title, duration, budget }) =>
        `  ${String(duration).padStart(5)} ms / ${budget} ms  ${title}`),
    ];
    console.log(`\n${lines.join("\n")}`);
    for (const { title, duration, budget } of slow) {
      const level = duration > budget * this.factor ? "error" : "warning";
      // GitHub annotations make budget problems visible on the pull request.
      if (process.env.GITHUB_ACTIONS) console.log(`::${level}::Unit test took ${duration} ms (budget ${budget} ms): ${title}`);
    }
    if (failing.length) {
      console.log(`\n${failing.length} unit test(s) exceeded budget × ${this.factor}. Make them faster (mock time and I/O, `
        + "use the shared database fixture), or annotate a justified budget. See AGENTS.md › Testing and CI speed.");
      if (result.status === "passed") return { status: "failed" as const };
    }
  }

  printsToStdio() {
    return true;
  }
}
