import { expect, test } from "@playwright/test";
import { previewLocale } from "../../lib/invite-preview";

test("invite previews pick the best supported language from Accept-Language", () => {
  expect(previewLocale(null)).toBe("en");
  expect(previewLocale("")).toBe("en");
  expect(previewLocale("fi")).toBe("fi");
  expect(previewLocale("fi-FI,fi;q=0.9,en;q=0.8")).toBe("fi");
  expect(previewLocale("en-US,fi;q=0.9")).toBe("en");
  expect(previewLocale("sv;q=1,fi;q=0.5")).toBe("fi");
  expect(previewLocale("de,sv")).toBe("en");
  expect(previewLocale("fi;q=0,en;q=0.1")).toBe("en");
  expect(previewLocale("en;q=0.2,fi;q=0.8")).toBe("fi");
});
