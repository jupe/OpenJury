/** Where the user's own entry placed, from get_my_competition_results. */
export type MyResult = { competition_id: string; rank: number; ranked_count: number };

/** "You won!", "You placed 2nd", … as a message key and its values; ties share a rank. */
export function placeMessage(rank: number, count: number): { message: string; values?: Record<string, number> } {
  if (rank === 1) return { message: "You won!" };
  if (rank === 2) return { message: "You placed 2nd" };
  if (rank === 3) return { message: "You placed 3rd" };
  return { message: "You placed {rank} of {count}", values: { rank, count } };
}
