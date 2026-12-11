// Safe to import in browser code (no database imports).

/** once: everyone at the same moment. zone: at an hour in each person's own time zone. habit: at the hour each person usually opens. */
export const SEND_TIMES = ["once", "zone", "habit"] as const;
export type SendTime = (typeof SEND_TIMES)[number];
/** `warmupFrom` is the day a warm-up began, as YYYY-MM-DD, in `warmupZone`. */
export type SendingRules = { limitHours: number | null; warmupFrom: string | null; warmupZone: string | null };

/** How far back opens count for "when they usually open". */
export const HABIT_DAYS = 180;
/** Fewer opens than this say nothing about when people in general open. */
export const HABIT_MIN_OPENS = 20;
export const WARMUP_DAYS = 28;
/** Emails on the first day of a warm-up, and how much more on each next day. */
const FIRST_DAY = 50;
const GROWTH = 1.35;

/** How many emails may go out on a day of the warm-up. Null once it is over. */
export function warmupCap(from: string, day: string): number | null {
  const n = Math.round((Date.parse(day) - Date.parse(from)) / 86_400_000);
  if (!Number.isFinite(n) || n >= WARMUP_DAYS) return null;
  const cap = FIRST_DAY * GROWTH ** Math.max(0, n);
  return cap < 1000 ? Math.round(cap / 10) * 10 : Math.round(cap / 100) * 100;
}

const hourName = (h: number) => `${String(h).padStart(2, "0")}:00`;
export const describeSendTime = (t: string, hour: number): string =>
  t === "zone" ? `At ${hourName(hour)} where each person lives` : t === "habit" ? `At the hour each person usually opens email; ${hourName(hour)} for people without opens, until enough others show a better hour` : "To everyone at once";
