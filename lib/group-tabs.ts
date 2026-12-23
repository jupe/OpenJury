/** The sections of a group's admin page, in tab order: competitions are what admins come for. */
export const groupTabs = ["competitions", "members", "settings"] as const;
export type GroupTab = (typeof groupTabs)[number];

/**
 * The tab a group page URL shows: `?tab=` when it names one, else Competitions.
 * `?editCompetition=` opens that draft's form, which lives in Competitions.
 */
export function resolveGroupTab(params: Pick<URLSearchParams, "get">): GroupTab {
  if (params.get("editCompetition")) return "competitions";
  const requested = params.get("tab");
  return groupTabs.find((tab) => tab === requested) ?? "competitions";
}

/** The query that selects a tab. It drops `editCompetition`, so the form does not reopen later. */
export function groupTabQuery(search: string, tab: GroupTab): string {
  const params = new URLSearchParams(search);
  params.delete("editCompetition");
  params.set("tab", tab);
  return `?${params}`;
}
