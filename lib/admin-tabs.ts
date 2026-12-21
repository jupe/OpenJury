/** The sections of a competition's admin page, in tab order. */
export const adminTabs = ["overview", "attendees", "entries", "results", "settings"] as const;
export type AdminTab = (typeof adminTabs)[number];

/** Rankings exist only once voting has started, so the Results tab waits until then. */
export function availableAdminTabs(status: string): AdminTab[] {
  return ["voting", "review_pending", "results_published"].includes(status)
    ? [...adminTabs]
    : adminTabs.filter((tab) => tab !== "results");
}

/**
 * The tab an admin most likely needs now: a draft is still being set up, a
 * running competition is followed, and closed voting waits for review.
 */
export function defaultAdminTab(status: string): AdminTab {
  if (status === "draft") return "settings";
  if (status === "review_pending" || status === "results_published") return "results";
  return "overview";
}

/** The requested tab (e.g. from `?tab=`) when it exists for this status, else the default. */
export function resolveAdminTab(requested: string | null | undefined, status: string): AdminTab {
  const available = availableAdminTabs(status);
  return available.find((tab) => tab === requested) ?? defaultAdminTab(status);
}
