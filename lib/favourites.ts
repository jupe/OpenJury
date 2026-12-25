/** How many favourites a vote names: three, or one fewer than there are options (as save_favourites requires). */
export const favouriteCount = (options: number) => Math.min(3, options - 1);

/** The option numbers in order of preference; null is a place still open. */
export type Picks = (number | null)[];

/**
 * Tapping an option gives it the best open place; tapping a chosen one opens
 * its place again. The other places stay as they are, so swapping two
 * options takes no more than choosing those two again. With every place
 * taken, another option changes nothing.
 */
export function togglePick(picks: Picks, option: number): Picks {
  const place = picks.indexOf(option);
  const target = place >= 0 ? place : picks.indexOf(null);
  return target < 0 ? picks : picks.map((pick, index) => (index === target ? (place >= 0 ? null : option) : pick));
}

/** The saved vote as picks; `choice` is 1 for the favourite. */
export function savedPicks(options: { entry_number: number; choice: number | null }[]): Picks {
  return Array.from({ length: favouriteCount(options.length) }, (_, index) =>
    options.find((option) => option.choice === index + 1)?.entry_number ?? null);
}

/** One option per line, as typed or pasted; blank lines are skipped. */
export function parseOptions(text: string) {
  return text.split("\n").map((line) => line.trim()).filter(Boolean);
}

/** Why these options cannot be saved yet, or null. The database checks the same. */
export function optionsProblem(options: string[]) {
  if (options.length < 2 || options.length > 50) return "Add 2 to 50 options";
  if (options.some((option) => Array.from(option).length > 100)) return "Option names must contain 1 to 100 characters";
  if (new Set(options.map((option) => option.toLowerCase())).size < options.length) return "Option names must be unique";
  return null;
}
