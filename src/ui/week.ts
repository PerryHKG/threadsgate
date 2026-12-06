/** Week arithmetic in the brand's time zone (weeks start Monday). */
import { slotToUtcIso, utcToLocal } from "../core/schedule";

export function addDays(localDate: string, n: number): string {
  const d = new Date(`${localDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** ISO weekday 1 (Mon) .. 7 (Sun) for a local YYYY-MM-DD. */
export function isoWeekday(localDate: string): number {
  return new Date(`${localDate}T00:00:00Z`).getUTCDay() || 7;
}

export function mondayOf(localDate: string): string {
  return addDays(localDate, 1 - isoWeekday(localDate));
}

/**
 * Default review week: from Friday onwards the PR team is preparing *next* week,
 * so the simulator opens on next Monday; otherwise the current week.
 */
export function defaultWeekStart(timeZone: string, now = new Date()): string {
  const today = utcToLocal(now.toISOString(), timeZone).date;
  const monday = mondayOf(today);
  return isoWeekday(today) >= 5 ? addDays(monday, 7) : monday;
}

export function weekRange(weekStart: string, timeZone: string): { from: string; to: string } {
  return { from: slotToUtcIso(weekStart, "00:00", timeZone), to: slotToUtcIso(addDays(weekStart, 7), "00:00", timeZone) };
}
