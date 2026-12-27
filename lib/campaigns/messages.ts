// Safe to import in browser code. Messages with values that lib code writes in English, often in the database by the
// worker (a reason for a pause, a note on one send), and that agents read in English. Shown to people in their language.
import type { T } from "@/lib/i18n/translate";

const PATTERNS: [RegExp, (t: T, x: RegExpMatchArray) => string][] = [
  [/^Had another email within (\d+) hours?\.$/, (t, x) => t("Had another email within {n, plural, one {# hour} other {# hours}}.", { n: Number(x[1]) })],
  [/^Stopped after (\d+) failures in a row\. Inboxmill could not put the message together\.$/, (t, x) => t("Stopped after {n} failures in a row. Inboxmill could not put the message together.", { n: x[1] })],
  [/^Stopped after (\d+) failures in a row\. Last error: ([\s\S]*)$/, (t, x) => t("Stopped after {n} failures in a row. Last error: {error}", { n: x[1], error: x[2] })],
  [/^The website answered with (\d+)\.$/, (t, x) => t("The website answered with {status}.", { status: x[1] })],
  [/^Not delivered\.$/, (t) => t("Not delivered.")],
  [/^Not delivered \((\d+)\)\.$/, (t, x) => t("Not delivered ({code}).", { code: x[1] })],
  [/^Your mail provider refused to send: ([\s\S]*)$/, (t, x) => t("Your mail provider refused to send: {error}", { error: x[1] })],
  [/^This is not an email address: ([\s\S]*)$/, (t, x) => t("This is not an email address: {address}", { address: x[1] })],
  [/^Send a test to at most (\d+) addresses at a time\.$/, (t, x) => t("Send a test to at most {n} addresses at a time.", { n: x[1] })],
  [/^Paused by agent key "([\s\S]*)"\.$/, (t, x) => t('Paused by agent key "{name}".', { name: x[1] })],
  [/^This email shows \{\{coupon\}\}, but has no discount code\. Add one under Setup, or take \{\{coupon\}\} out\.$/, (t) => t("This email shows {tag}, but has no discount code. Add one under Setup, or take {tag} out.", { tag: "{{coupon}}" })],
  [/^An A\/B test needs at least (\d+) people\. Turn the test off, or choose more people\.$/, (t, x) => t("An A/B test needs at least {n} people. Turn the test off, or choose more people.", { n: x[1] })],
];

/** A message from lib code in the reader's language: those with values by their pattern, the rest as marked with m(). */
export function showMessage(t: T, text: string): string {
  for (const [re, show] of PATTERNS) {
    const x = text.match(re);
    if (x) return show(t, x);
  }
  return t(text);
}
