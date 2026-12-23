import { expect, test } from "@playwright/test";
import { groupTabQuery, groupTabs, resolveGroupTab } from "../../lib/group-tabs";

const resolve = (search: string) => resolveGroupTab(new URLSearchParams(search));

test("competitions come first and open by default", () => {
  expect(groupTabs).toEqual(["competitions", "members", "settings"]);
  expect(resolve("")).toBe("competitions");
  expect(resolve("?tab=bogus")).toBe("competitions");
});

test("the URL selects a tab", () => {
  expect(resolve("?tab=members")).toBe("members");
  expect(resolve("?tab=settings")).toBe("settings");
});

test("a link to edit a draft always shows competitions, and changing tabs drops it", () => {
  expect(resolve("?tab=members&editCompetition=abc")).toBe("competitions");
  expect(groupTabQuery("?editCompetition=abc&x=1", "members")).toBe("?x=1&tab=members");
});
