// What each kind of step is called, looks like and starts as, and how a step reads on the canvas.
import { Bell, CalendarClock, Clock, Filter as FilterIcon, GitFork, Hourglass, Mail, MessageCircle, MessageSquareText, UserPen, Users, Webhook } from "lucide-react";
import { describeFilter, emptyFilter } from "@/lib/contacts/filter-types";
import type { StepInput, StepStat } from "@/lib/flows/service";
import { describeAbout, type Step } from "@/lib/flows/types";
import type { Format } from "@/lib/format";
import { m, type T } from "@/lib/i18n/translate";

export type Kind = Step["type"];
export type Ready = { email: boolean; sms: boolean; whatsapp: boolean };
/** What the steps can point to. */
export type Options = { team: { id: string; name: string }[]; addresses: { id: string; host: string }[]; topics: { id: string; name: string }[] };

export const kinds: Record<Kind, { icon: typeof Mail; chip: string; label: string; about: string }> = {
  email: { icon: Mail, chip: "bg-blue-soft text-blue", label: m("Email"), about: m("Send an email you write for this flow.") },
  sms: { icon: MessageSquareText, chip: "bg-leaf-soft text-leaf", label: "SMS", about: m("Text people who agreed to SMS.") },
  whatsapp: { icon: MessageCircle, chip: "bg-leaf-soft text-leaf", label: "WhatsApp", about: m("Message people who agreed to WhatsApp.") },
  push: { icon: Bell, chip: "bg-wheat-soft text-[#8a5d0c]", label: m("Notification"), about: m("Notify the person's browser, if it agreed.") },
  wait: { icon: Clock, chip: "bg-mist text-muted", label: m("Wait"), about: m("Hold everyone for a set time.") },
  until: { icon: Hourglass, chip: "bg-mist text-muted", label: m("Wait until they act"), about: m("Until they order, click or do something else, up to a limit.") },
  clock: { icon: CalendarClock, chip: "bg-mist text-muted", label: m("Wait for a time"), about: m("Until a time of day, on the days you choose.") },
  check: { icon: FilterIcon, chip: "bg-mist text-ink", label: m("Condition"), about: m("Only matching people go on. The others leave.") },
  split: { icon: GitFork, chip: "bg-ink/10 text-ink", label: m("Split"), about: m("Two branches: by a condition, by what started the flow, or at random to test two ways.") },
  change: { icon: UserPen, chip: "bg-wheat-soft text-[#8a5d0c]", label: m("Change the contact"), about: m("Set a field, put a tag on or off, or stop a topic.") },
  notify: { icon: Users, chip: "bg-wheat-soft text-[#8a5d0c]", label: m("Tell the team"), about: m("Email one person of your team about the contact.") },
  webhook: { icon: Webhook, chip: "bg-wheat-soft text-[#8a5d0c]", label: m("Webhook"), about: m("Send the contact to another app.") },
};
/** The kinds as the "Add a step" dialog groups them. */
export const GROUPS: [string, Kind[]][] = [
  [m("Write to them"), ["email", "sms", "whatsapp", "push"]],
  [m("Let time pass"), ["wait", "until", "clock"]],
  [m("Decide"), ["check", "split"]],
  [m("Do something"), ["change", "notify", "webhook"]],
];
export const blank: Record<Kind, (o: Options) => StepInput> = {
  wait: () => ({ type: "wait", amount: 1, unit: "days" }),
  email: () => ({ type: "email" }),
  sms: () => ({ type: "sms", text: "" }),
  whatsapp: () => ({ type: "whatsapp", text: "" }),
  push: () => ({ type: "push", title: "", text: "", url: "https://" }),
  check: () => ({ type: "check", filter: emptyFilter() }),
  split: () => ({ type: "split", filter: emptyFilter(), yes: [], no: [] }),
  until: () => ({ type: "until", event: "order", amount: 3, unit: "days" }),
  clock: () => ({ type: "clock", at: "09:00", days: [1, 2, 3, 4, 5, 6, 7] }),
  change: () => ({ type: "change", what: "tag_add", name: "" }),
  notify: (o) => ({ type: "notify", memberId: o.team[0]?.id ?? "", text: "" }),
  webhook: (o) => ({ type: "webhook", endpointId: o.addresses[0]?.id ?? "" }),
};

/** "Mon" for 1 to "Sun" for 7, in the reader's language. 1 January 2024 was a Monday. */
export const weekday = (f: Format, day: number) => f.dateWith(new Date(Date.UTC(2024, 0, day)), { weekday: "short", timeZone: "UTC" });
const short = (s: string, n = 70) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function describe(t: T, f: Format, step: Step, stat: StepStat | undefined, on: Options & { everyone: boolean }): { title: string; sub: string } {
  switch (step.type) {
    case "wait": {
      const n = step.amount;
      const title =
        step.unit === "minutes"
          ? t("Wait {n, plural, one {# minute} other {# minutes}}", { n })
          : step.unit === "hours"
            ? t("Wait {n, plural, one {# hour} other {# hours}}", { n })
            : t("Wait {n, plural, one {# day} other {# days}}", { n });
      return { title, sub: t("Then everyone moves on.") };
    }
    case "email":
      return { title: stat?.subject?.trim() ? stat.subject : t("Email without a subject yet"), sub: on.everyone ? t("To every customer, subscribed or not.") : t("To everyone still subscribed.") };
    case "sms":
      return { title: short(step.text), sub: t("Only to people who agreed to SMS. Others skip it.") };
    case "whatsapp":
      return { title: short(step.text), sub: t("Only to people who agreed to WhatsApp. Others skip it.") };
    case "push":
      return { title: short(step.title), sub: short(step.text) };
    case "check":
      return { title: short(describeFilter(step.filter, t), 110), sub: t("People who do not match leave the flow here.") };
    case "until": {
      const what = step.event === "order" ? t("Wait until they order") : step.event === "click" ? t("Wait until they click in an email") : t("Wait until “{name}” happens", { name: step.name ?? "" });
      const n = step.amount;
      const limit =
        step.unit === "minutes"
          ? t("At most {n, plural, one {# minute} other {# minutes}}. Then they go on either way.", { n })
          : step.unit === "hours"
            ? t("At most {n, plural, one {# hour} other {# hours}}. Then they go on either way.", { n })
            : t("At most {n, plural, one {# day} other {# days}}. Then they go on either way.", { n });
      return { title: short(what), sub: limit };
    }
    case "clock":
      return { title: t("Wait until {time}", { time: step.at }), sub: step.days.length === 7 ? t("The next time it is that hour, on any day.") : t("The next time it is that hour on {days}.", { days: f.list([...step.days].sort().map((d) => weekday(f, d)), "disjunction") }) };
    case "webhook":
      return { title: on.addresses.find((a) => a.id === step.endpointId)?.host ?? t("The address is gone"), sub: t("Gets the contact, and the order if the flow is about one.") };
    case "notify":
      return { title: t("Tell {name}", { name: on.team.find((x) => x.id === step.memberId)?.name ?? t("someone who left") }), sub: short(step.text) };
    case "change":
      return {
        title: short(
          step.what === "tag_add"
            ? t("Put the tag “{tag}” on", { tag: step.name })
            : step.what === "tag_remove"
              ? t("Take the tag “{tag}” off", { tag: step.name })
              : step.what === "topic_stop"
                ? t("Stop the topic “{topic}”", { topic: on.topics.find((x) => x.id === step.name)?.name ?? "?" })
                : step.value
                  ? t("Set “{field}” to “{value}”", { field: step.name, value: step.value })
                  : t("Empty the field “{field}”", { field: step.name }),
        ),
        sub: t("Then they go on at once."),
      };
    case "split":
      if (step.test) return { title: t("Test two ways: {yes}% and {no}%", { yes: step.percent ?? 50, no: 100 - (step.percent ?? 50) }), sub: t("Once it is clear which branch does better, everyone new takes it.") };
      if (step.about) return { title: short(t("If {what}", { what: describeAbout(step.about, t) }), 110), sub: t("Then the yes branch, otherwise the no branch. Both then go on below.") };
      if (step.percent)
        return { title: t("At random: {yes}% and {no}%", { yes: step.percent, no: 100 - step.percent }), sub: t("Chance decides, and stays the same for each person. Both branches then go on below.") };
      return { title: short(describeFilter(step.filter, t), 110), sub: t("Matching people take the yes branch, the others the no branch. Both then go on below.") };
  }
}

