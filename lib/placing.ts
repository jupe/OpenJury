/** Where the user's own entry placed, from get_my_competition_results. */
export type MyResult = { competition_id: string; rank: number };

/**
 * "You won!", "You placed 2nd", "You placed 5th" as a message key and its
 * values; ties share a rank. There is no "of N": published ranks stay as
 * they were when an entrant later deletes their account, so a count of the
 * remaining entries could read "5th of 4".
 */
export function placeMessage(rank: number, locale: string): { message: string; values?: Record<string, string> } {
  if (rank === 1) return { message: "You won!" };
  if (rank === 2) return { message: "You placed 2nd" };
  if (rank === 3) return { message: "You placed 3rd" };
  return { message: "You placed {place}", values: { place: ordinal(rank, locale) } };
}

const suffixes: Record<string, string> = { one: "st", two: "nd", few: "rd", other: "th" };

/** 4th, 11th, 22nd in English; 4., 11., 22. in Finnish. */
export function ordinal(value: number, locale: string) {
  if (locale === "fi") return `${value}.`;
  return `${value}${suffixes[new Intl.PluralRules("en", { type: "ordinal" }).select(value)] ?? "th"}`;
}
