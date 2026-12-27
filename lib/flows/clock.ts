// Finding the next time a clock on the wall says something. No database.

/** The calendar and the clock in a time zone at a moment. `weekday` is 1 Monday to 7 Sunday. */
function wall(now: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(now).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day, asUtc: Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) };
}
/** How far the zone is ahead of UTC then, in milliseconds. */
const offset = (at: Date, zone: string) => wall(at, zone).asUtc - Math.floor(at.getTime() / 1000) * 1000;

/** Today is one of these days in the zone, and it is `at` there already or later. */
export function clockPassed(now: Date, zone: string, at: string, days: number[]): boolean {
  const [hour, minute] = at.split(":").map(Number);
  const today = wall(now, zone);
  const moment = Date.UTC(today.y, today.m - 1, today.d, hour, minute);
  return today.asUtc >= moment && days.includes(new Date(moment).getUTCDay() || 7);
}

/** When today began in the zone. */
export function dayStart(now: Date, zone: string): Date {
  const today = wall(now, zone);
  const local = Date.UTC(today.y, today.m - 1, today.d);
  return new Date(local - offset(new Date(local - offset(new Date(local), zone)), zone));
}

/** The next moment after `now` when it is `at` ("09:30") in the zone, on one of these days (1 Monday to 7 Sunday). */
export function nextClock(now: Date, zone: string, at: string, days: number[]): Date {
  const [hour, minute] = at.split(":").map(Number);
  const today = wall(now, zone);
  for (let ahead = 0; ahead <= 7; ahead++) {
    const local = Date.UTC(today.y, today.m - 1, today.d + ahead, hour, minute);
    if (!days.includes(new Date(local).getUTCDay() || 7)) continue;
    // The offset that holds at that hour, not the one now: the clocks may change in between.
    const guess = new Date(local - offset(new Date(local), zone));
    // When the clocks go back, an hour comes twice: the first one still ahead counts.
    const twice = [-3, 3].map((h) => new Date(local - offset(new Date(guess.getTime() + h * 3600_000), zone))).filter((x) => wall(x, zone).asUtc === local);
    // When they go forward, an hour is missing: then the moment right after it.
    const all = twice.length ? twice : [new Date(local - offset(guess, zone))];
    const moment = all.sort((a, b) => a.getTime() - b.getTime()).find((x) => x > now);
    if (moment) return moment;
  }
  // No day chosen: nothing to wait for.
  return now;
}
