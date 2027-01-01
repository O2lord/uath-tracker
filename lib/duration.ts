// Turns a number of hours into words: "5 hours", "1 day 2 hours", "1 week 3 days", "1 month 1 week", "1 year 2 months".
// A month counts as 30 days and a year as 365.

const UNITS = [
  { name: "year", hours: 365 * 24 },
  { name: "month", hours: 30 * 24 },
  { name: "week", hours: 7 * 24 },
  { name: "day", hours: 24 },
  { name: "hour", hours: 1 },
] as const;

const count = (n: number, name: string) => `${n} ${name}${n === 1 ? "" : "s"}`;

/** The largest unit that fits, and the next one down when there is some left over. */
export function formatDuration(totalHours: number): string {
  const hours = Math.max(0, Math.floor(totalHours));
  const at = UNITS.findIndex((u) => hours >= u.hours);
  if (at === -1) return "under 1 hour";

  const first = UNITS[at];
  const text = count(Math.floor(hours / first.hours), first.name);
  const second = UNITS[at + 1];
  const rest = second ? Math.floor((hours % first.hours) / second.hours) : 0;
  return rest > 0 ? `${text} ${count(rest, second.name)}` : text;
}
