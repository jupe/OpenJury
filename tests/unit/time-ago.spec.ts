import { expect, test } from "@playwright/test";
import { timeAgo } from "../../lib/relativeTime";

// Loading ICU's relative-time data is a one-off process cost, not this code's.
test.beforeAll(() => { timeAgo("en", 1); timeAgo("fi", 1); });

test("past moments read as minutes, hours or days ago, and as a date after a month", () => {
  expect(timeAgo("en", 30_000)).toBe("1 minute ago");
  expect(timeAgo("en", 3 * 3_600_000)).toBe("3 hours ago");
  expect(timeAgo("en", 2 * 86_400_000)).toBe("2 days ago");
  expect(timeAgo("fi", 86_400_000)).toBe("eilen");
  expect(timeAgo("en", 30 * 86_400_000)).toBeNull();
});
