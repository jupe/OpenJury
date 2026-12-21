import { expect, test } from "@playwright/test";
import { availableAdminTabs, defaultAdminTab, resolveAdminTab } from "../../lib/admin-tabs";

test("admin tabs open where the competition needs attention", () => {
  expect(defaultAdminTab("draft")).toBe("settings");
  expect(defaultAdminTab("submission")).toBe("overview");
  expect(defaultAdminTab("voting")).toBe("overview");
  expect(defaultAdminTab("review_pending")).toBe("results");
  expect(defaultAdminTab("results_published")).toBe("results");
});

test("the results tab exists only once voting has started", () => {
  expect(availableAdminTabs("draft")).toEqual(["overview", "attendees", "entries", "settings"]);
  expect(availableAdminTabs("submission")).toEqual(["overview", "attendees", "entries", "settings"]);
  expect(availableAdminTabs("voting")).toEqual(["overview", "attendees", "entries", "results", "settings"]);
  expect(availableAdminTabs("review_pending")).toContain("results");
});

test("a requested tab is kept only when it exists for the status", () => {
  expect(resolveAdminTab("attendees", "submission")).toBe("attendees");
  expect(resolveAdminTab("results", "submission")).toBe("overview");
  expect(resolveAdminTab("results", "review_pending")).toBe("results");
  expect(resolveAdminTab("bogus", "draft")).toBe("settings");
  expect(resolveAdminTab(null, "voting")).toBe("overview");
});
