import { defineConfig } from "@playwright/test";

// Unit tests: no browser, no web server, no network. Each must finish within
// its duration budget (tests/unit/support/duration-budget.ts); see AGENTS.md.
export default defineConfig({
  testDir: "./tests/unit",
  testMatch: "**/*.spec.{ts,js}",
  globalSetup: "./tests/unit/support/global-setup.ts",
  // Files run in parallel; a file's tests share one worker, so its database and
  // warm-up are prepared once instead of once per test spread across workers.
  fullyParallel: false,
  // Hosted runners have two physical cores: a second worker would load its own
  // database and compete for the CPU while tests are being timed.
  workers: process.env.CI ? 1 : undefined,
  forbidOnly: !!process.env.CI,
  // Unit tests are deterministic: a retry would only hide a real problem.
  retries: 0,
  timeout: 5_000,
  reporter: [[process.env.CI ? "line" : "list"], ["./tests/unit/support/duration-budget.ts"]],
});
