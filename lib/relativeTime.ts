const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * A future moment as "in 20 minutes", "in 5 hours", "tomorrow" or "in 5
 * days", localized. Hours run up to two days, so "in 30 hours" reads as
 * hours while a deadline is close.
 */
export function relativeTime(locale: string, until: number) {
  const format = new Intl.RelativeTimeFormat(locale === "fi" ? "fi-FI" : "en", { numeric: "auto" });
  if (until >= 2 * DAY) return format.format(Math.round(until / DAY), "day");
  if (until >= HOUR) return format.format(Math.round(until / HOUR), "hour");
  return format.format(Math.max(1, Math.round(until / MINUTE)), "minute");
}
