import { expect, test } from "@playwright/test";
import { usageMode } from "../../lib/usage-mode";

test("an account's mode is unknown until it is recorded", () => {
  expect(usageMode({})).toBeNull();
  expect(usageMode({ last_app_at: null, last_browser_at: null })).toBeNull();
});

test("an account that has used only one mode shows that mode", () => {
  expect(usageMode({ last_app_at: "2026-10-01T12:00:00Z", last_browser_at: null })).toBe("app");
  expect(usageMode({ last_app_at: null, last_browser_at: "2026-10-01T12:00:00Z" })).toBe("browser");
});

test("the app wins over later browser use until it has gone unused for 30 days", () => {
  const last_app_at = "2026-10-01T12:00:00Z";
  expect(usageMode({ last_app_at, last_browser_at: "2026-09-01T12:00:00Z" })).toBe("app");
  expect(usageMode({ last_app_at, last_browser_at: "2026-10-31T11:59:00Z" })).toBe("app");
  expect(usageMode({ last_app_at, last_browser_at: "2026-10-31T12:00:00Z" })).toBe("browser");
});
