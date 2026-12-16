// What the check before sending can find, in words. Safe to import in browser code.
import { m, type T } from "@/lib/i18n/translate";

export type Finding = {
  id: "address" | "preview" | "alt" | "size" | "test" | "warmup" | "countdown" | "feed" | "reviews" | "account" | "empty" | "placeholder";
  /** stop: it cannot be sent like this. look: it can, but the owner may want to change it. */
  level: "stop" | "look";
  n?: number;
};

export const NO_POSTS = m("The blog in this email could not be read, or has no posts. Check its address in the design step, or try again in a few minutes.");
export const NO_ADDRESS = m("Add your business name and postal address first, in Settings under Brand. It goes under every email: the law asks for it in most countries, and spam filters look for it.");

export function findingText(t: T, f: Finding): string {
  switch (f.id) {
    case "address":
      return t(NO_ADDRESS);
    case "preview":
      return t("No preview text. Inboxes show the first words of the email instead.");
    case "alt":
      return t("{n, plural, one {# picture has} other {# pictures have}} no description. Many people see an email without pictures first.", { n: f.n ?? 0 });
    case "empty":
      return t("{n, plural, one {# picture is} other {# pictures are}} still empty. {n, plural, one {It is} other {They are}} left out of the email.", { n: f.n ?? 0 });
    case "placeholder":
      return t("{n, plural, one {# button still leads} other {# buttons still lead}} to example.com. Put your own address there.", { n: f.n ?? 0 });
    case "size":
      return t("This email is {n, number} KB. Gmail cuts emails off at 102 KB, and the unsubscribe link with it.", { n: f.n ?? 0 });
    case "feed":
      return t(NO_POSTS);
    case "reviews":
      return t("{n, plural, one {# review in this email is} other {# reviews in this email are}} no longer published, so people do not see {n, plural, one {it} other {them}}.", { n: f.n ?? 0 });
    case "account":
      return t("This email links to the customer page, which is off, so the link leads nowhere. Turn the page on in Settings under Customer page, or take the link out.");
    case "countdown":
      return t("A countdown in this email has ended already. People would see zeros.");
    case "test":
      return t("You have not sent a test of this email yet.");
    case "warmup":
      return t("Your sending address is new, and this goes to {n, number} people. Turn on the warm-up in Settings under Sending rules, or mail services may treat it as spam.", { n: f.n ?? 0 });
  }
}
