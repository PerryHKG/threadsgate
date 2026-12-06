/** Time-zone aware slot helpers (no external tz library; uses Intl). */

function tzOffsetMinutes(utcMs: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(dtf.formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((asUtc - utcMs) / 60000);
}

/** Convert a local date ("YYYY-MM-DD") + slot ("HH:MM") in `timeZone` to a UTC ISO string. */
export function slotToUtcIso(localDate: string, slot: string, timeZone: string): string {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  const sm = /^(\d{2}):(\d{2})$/.exec(slot);
  if (!dm || !sm) throw new Error(`invalid local date/slot: ${localDate} ${slot}`);
  const naive = Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(sm[1]), Number(sm[2]));
  // Two-pass to settle DST edges.
  let utc = naive - tzOffsetMinutes(naive, timeZone) * 60000;
  utc = naive - tzOffsetMinutes(utc, timeZone) * 60000;
  return new Date(utc).toISOString();
}

/** Local "YYYY-MM-DD" and "HH:MM" for a UTC instant in `timeZone`. */
export function utcToLocal(utcIso: string, timeZone: string): { date: string; time: string } {
  const d = new Date(utcIso);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return { date, time };
}

/** True if the UTC instant lands exactly on one of the brand's local slots. */
export function isOnSlot(utcIso: string, slots: string[], timeZone: string): boolean {
  return slots.includes(utcToLocal(utcIso, timeZone).time);
}
