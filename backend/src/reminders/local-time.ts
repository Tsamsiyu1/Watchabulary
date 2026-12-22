/** Der Lerntag beginnt wie in Anki um 4 Uhr morgens (im Frontend: learningDayStart). */
const DAY_START_HOUR = 4;

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Uhrzeit vor Ort, geschrieben als wäre sie UTC, damit sich damit rechnen lässt. */
function wallClock(now: Date, timeZone: string): Date {
  const format = new Intl.DateTimeFormat("en", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  const part = Object.fromEntries(format.formatToParts(now).map(({ type, value }) => [type, Number(value)]));
  return new Date(Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second));
}

/** Tag (2027-01-04) und Minuten seit Mitternacht vor Ort */
export function localTime(now: Date, timeZone: string): { date: string; minutes: number } {
  const local = wallClock(now, timeZone);
  return { date: local.toISOString().slice(0, 10), minutes: local.getUTCHours() * 60 + local.getUTCMinutes() };
}

/** Beginn des laufenden Lerntags in einer Zeitzone */
export function learningDayStart(now: Date, timeZone: string): Date {
  const local = wallClock(now, timeZone);
  const start = new Date(local);
  start.setUTCHours(DAY_START_HOUR, 0, 0, 0);
  if (local < start) start.setUTCDate(start.getUTCDate() - 1);
  // Der Abstand zu UTC kann um 4 Uhr ein anderer sein als jetzt (Zeitumstellung)
  const offsetAt = (at: Date) => wallClock(at, timeZone).getTime() - Math.floor(at.getTime() / 1000) * 1000;
  const guess = new Date(start.getTime() - offsetAt(now));
  return new Date(start.getTime() - offsetAt(guess));
}
