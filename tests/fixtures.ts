import { test as base } from "@playwright/test";

export { expect, type Page } from "@playwright/test";

/*
 * Shared setup for the browser specs. Finnish is the app's default language,
 * but most checks read the English text, so each page starts with English as
 * the visitor's saved choice. A test opts out with
 * `test.use({ savedLocale: null })` to see what a fresh visitor gets, or picks
 * Finnish with `savedLocale: "fi"`. A choice the page or test saves later
 * (the language switch, or its own init script) is kept across reloads.
 */
export const test = base.extend<{ savedLocale: "en" | "fi" | null }>({
  savedLocale: ["en", { option: true }],
  context: async ({ context, savedLocale }, provide) => {
    if (savedLocale) {
      await context.addInitScript((locale) => {
        try {
          if (localStorage.getItem("openjury:locale") === null) localStorage.setItem("openjury:locale", locale);
        } catch {
          // Pages without storage, such as about:blank, have no language to set.
        }
      }, savedLocale);
    }
    await provide(context);
  },
});
