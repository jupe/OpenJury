import { expect, test } from "@playwright/test";
import { invitePreviewLocale, previewLocale } from "../../lib/invite-preview";

test("invite previews pick the best supported language from Accept-Language, Finnish by default", () => {
  expect(previewLocale(null)).toBe("fi");
  expect(previewLocale("")).toBe("fi");
  expect(previewLocale("fi")).toBe("fi");
  expect(previewLocale("fi-FI,fi;q=0.9,en;q=0.8")).toBe("fi");
  expect(previewLocale("en-US,fi;q=0.9")).toBe("en");
  expect(previewLocale("sv;q=1,fi;q=0.5")).toBe("fi");
  expect(previewLocale("de,sv")).toBe("fi");
  expect(previewLocale("fi;q=0,en;q=0.1")).toBe("en");
  expect(previewLocale("en;q=0.2,fi;q=0.8")).toBe("fi");
});

test("invite previews use the group's language when it has one", () => {
  expect(invitePreviewLocale("en", "fi")).toBe("en");
  expect(invitePreviewLocale("fi", "en-US")).toBe("fi");
  expect(invitePreviewLocale(undefined, "en-US")).toBe("en");
  expect(invitePreviewLocale("sv", null)).toBe("fi");
});
