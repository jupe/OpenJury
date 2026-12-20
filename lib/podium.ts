/** "2 wins · 3 podium finishes", or only the podium count when there are no wins: "0 wins" reads as a slight. */
export function podiumDetail(winner: { gold: number; silver: number; bronze: number }, t: (message: string, values?: Record<string, number>) => string) {
  const podiums = winner.gold + winner.silver + winner.bronze;
  const finishes = t(podiums === 1 ? "{count} podium finish" : "{count} podium finishes", { count: podiums });
  if (!winner.gold) return finishes;
  return `${t(winner.gold === 1 ? "{count} win" : "{count} wins", { count: winner.gold })} · ${finishes}`;
}
