/** How an account uses OpenJury: as an installed app, or in a browser. */
export type UsageMode = "app" | "browser";

/** App use this long before the latest browser use still counts as using the app. */
export const APP_USE_WINDOW = 30 * 24 * 60 * 60_000;

/**
 * One person may use both, on different devices. The app wins while it is in
 * use: opening a link in a browser does not mean the app was given up.
 * Null until the account has been active since modes were first recorded.
 */
export function usageMode({ last_app_at: app, last_browser_at: browser }: {
  last_app_at?: string | null;
  last_browser_at?: string | null;
}): UsageMode | null {
  if (!app) return browser ? "browser" : null;
  if (!browser) return "app";
  return Date.parse(browser) - Date.parse(app) < APP_USE_WINDOW ? "app" : "browser";
}
