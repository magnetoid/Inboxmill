// The address of a countdown picture. It says when it ends, its colours and its language, signed so that nobody else can have pictures
// drawn here. It says nothing about the person whose email it is in.
import { signToken, verifyToken } from "@/lib/crypto";
import { isLocale, type Locale } from "@/lib/i18n/locales";

export type Countdown = { at: Date; background: string; ink: string; locale: Locale };

export const countdownUrl = (base: string, c: Countdown): string =>
  `${base}/t/d/${signToken({ k: "d", s: String(Math.floor(c.at.getTime() / 1000)), l: `${c.background.slice(1)}${c.ink.slice(1)}${c.locale}`.toLowerCase() })}`;

export function readCountdown(token: string): Countdown | null {
  const t = verifyToken(token);
  if (t?.k !== "d" || !/^\d{1,12}$/.test(t.s)) return null;
  const x = /^([0-9a-f]{6})([0-9a-f]{6})([a-z]{2})$/.exec(t.l ?? "");
  if (!x || !isLocale(x[3])) return null;
  return { at: new Date(Number(t.s) * 1000), background: `#${x[1]}`, ink: `#${x[2]}`, locale: x[3] };
}
