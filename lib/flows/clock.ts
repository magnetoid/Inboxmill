// Finding the next time a clock on the wall says something. No database.

/** The calendar and the clock in a time zone at a moment. `weekday` is 1 Monday to 7 Sunday. */
function wall(now: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(now).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day, asUtc: Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) };
}
/** How far the zone is ahead of UTC then, in milliseconds. */
const offset = (at: Date, zone: string) => wall(at, zone).asUtc - Math.floor(at.getTime() / 1000) * 1000;

/** The next moment after `now` when it is `at` ("09:30") in the zone, on one of these days (1 Monday to 7 Sunday). */
export function nextClock(now: Date, zone: string, at: string, days: number[]): Date {
  const [hour, minute] = at.split(":").map(Number);
  const today = wall(now, zone);
  for (let ahead = 0; ahead <= 7; ahead++) {
    const local = Date.UTC(today.y, today.m - 1, today.d + ahead, hour, minute);
    if (!days.includes(new Date(local).getUTCDay() || 7)) continue;
    // The offset that holds at that hour, not the one now: the clocks may change in between.
    const guess = new Date(local - offset(new Date(local), zone));
    const moment = new Date(local - offset(guess, zone));
    if (moment > now) return moment;
  }
  // No day chosen: nothing to wait for.
  return now;
}
