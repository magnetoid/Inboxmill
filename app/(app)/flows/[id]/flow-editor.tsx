"use client";
import { useConfirm } from "@/components/confirm";
import { SEND_ONLY, useCan } from "@/components/role";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Bell, Clock, Filter as FilterIcon, Flag, GitFork, Mail, MessageCircle, MessageSquareText, Plus, Trash2, Zap } from "lucide-react";
import { Badge, type Tone } from "@/components/ui";
import { FilterBuilder } from "@/components/filter-builder";
import { describeFilter, emptyFilter, type Filter } from "@/lib/contacts/filter-types";
import { canBeTransactional, describeTrigger, MAX_DEPTH, nobodyHeldBack, type FlowStatus, type Step, type Trigger } from "@/lib/flows/types";
import type { StepInput, StepStat } from "@/lib/flows/service";
import { Dialog, field, primary, quiet } from "../../forms/forms-client";
import { onceOrAgain, TriggerFields } from "../flows-client";
import { HOLDOUT_CHOICES } from "@/lib/campaigns/holdout-types";
import { deleteFlowAction, flowStatusAction, saveFlowAction } from "../actions";
import { useFormat, useT } from "@/components/i18n";
import { m, type T } from "@/lib/i18n/translate";

type FlowView = { id: string; name: string; status: FlowStatus; trigger: Trigger; steps: Step[]; agentNote?: string | null; holdoutPercent: number; transactional: boolean };
type Kind = Step["type"];
type Ready = { email: boolean; sms: boolean; whatsapp: boolean };

const statusLabel: Record<FlowStatus, [string, Tone]> = { live: [m("Live"), "leaf"], paused: [m("Paused"), "wheat"], draft: [m("Draft"), "grey"] };
const kinds: Record<Kind, { icon: typeof Mail; chip: string; label: string; about: string }> = {
  wait: { icon: Clock, chip: "bg-mist text-muted", label: m("Wait"), about: m("Hold everyone for a set time.") },
  email: { icon: Mail, chip: "bg-blue-soft text-blue", label: m("Email"), about: m("Send an email you write for this flow.") },
  sms: { icon: MessageSquareText, chip: "bg-leaf-soft text-leaf", label: "SMS", about: m("Text people who agreed to SMS.") },
  whatsapp: { icon: MessageCircle, chip: "bg-leaf-soft text-leaf", label: "WhatsApp", about: m("Message people who agreed to WhatsApp.") },
  push: { icon: Bell, chip: "bg-wheat-soft text-[#8a5d0c]", label: m("Notification"), about: m("Notify the person's browser, if it agreed.") },
  check: { icon: FilterIcon, chip: "bg-mist text-ink", label: m("Condition"), about: m("Only matching people go on. The others leave.") },
  split: { icon: GitFork, chip: "bg-ink/10 text-ink", label: m("Split"), about: m("Two branches: by a condition, or at random to compare two ways.") },
};
const blank: Record<Kind, () => StepInput> = {
  wait: () => ({ type: "wait", amount: 1, unit: "days" }),
  email: () => ({ type: "email" }),
  sms: () => ({ type: "sms", text: "" }),
  whatsapp: () => ({ type: "whatsapp", text: "" }),
  push: () => ({ type: "push", title: "", text: "", url: "https://" }),
  check: () => ({ type: "check", filter: emptyFilter() }),
  split: () => ({ type: "split", filter: emptyFilter(), yes: [], no: [] }),
};

/** Where a list of steps sits: the splits and branches that lead to it from the top list. */
type Addr = { at: number; branch: "yes" | "no" }[];
function listAt(steps: StepInput[], addr: Addr): StepInput[] {
  let list = steps;
  for (const { at, branch } of addr) {
    const s = list[at];
    list = s?.type === "split" ? s[branch] : [];
  }
  return list;
}
function withList(steps: StepInput[], addr: Addr, next: StepInput[]): StepInput[] {
  if (!addr.length) return next;
  const [{ at, branch }, ...rest] = addr;
  return steps.map((s, i) => (i === at && s.type === "split" ? { ...s, [branch]: withList(s[branch], rest, next) } : s));
}
/** A step's number at the start of a name, or after a branch. `lower` for the middle of a sentence. */
const stepName = (t: T, where: string, n: number, lower: boolean) => (where ? t("{where}, step {n}", { where, n }) : lower ? t("step {n}", { n }) : t("Step {n}", { n }));
/** "Step 2, yes branch": the list of steps a branch holds. */
function branchName(t: T, addr: Addr, lower = false): string {
  let where = "";
  for (const a of addr) {
    where = stepName(t, where, a.at + 1, lower);
    where = a.branch === "yes" ? t("{where}, yes branch", { where }) : t("{where}, no branch", { where });
  }
  return where;
}
/** "Step 3", or "Step 2, yes branch, step 1" inside a branch. */
const placeName = (t: T, addr: Addr, index: number, lower = false) => stepName(t, branchName(t, addr, lower), index + 1, lower);
const short = (s: string, n = 70) => (s.length > n ? `${s.slice(0, n)}…` : s);

function describe(t: T, step: Step, stat: StepStat | undefined, everyone: boolean): { title: string; sub: string } {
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
      return { title: stat?.subject?.trim() ? stat.subject : t("Email without a subject yet"), sub: everyone ? t("To every customer, subscribed or not.") : t("To everyone still subscribed.") };
    case "sms":
      return { title: short(step.text), sub: t("Only to people who agreed to SMS. Others skip it.") };
    case "whatsapp":
      return { title: short(step.text), sub: t("Only to people who agreed to WhatsApp. Others skip it.") };
    case "push":
      return { title: short(step.title), sub: short(step.text) };
    case "check":
      return { title: short(describeFilter(step.filter, t), 110), sub: t("People who do not match leave the flow here.") };
    case "split":
      if (step.percent)
        return { title: t("At random: {yes}% and {no}%", { yes: step.percent, no: 100 - step.percent }), sub: t("Chance decides, and stays the same for each person. Both branches then go on below.") };
      return { title: short(describeFilter(step.filter, t), 110), sub: t("Matching people take the yes branch, the others the no branch. Both then go on below.") };
  }
}

const Wire = () => <div className="mx-auto h-5 w-px bg-[#b3bdcd]" />;
const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="text-[13px] text-stamp">
      {text}
    </p>
  ) : null;

function StepFields({ draft, onChange, fields, ready }: { draft: StepInput; onChange: (s: StepInput) => void; fields: string[]; ready: Ready }) {
  const t = useT();
  if (draft.type === "wait")
    return (
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-[13px] font-medium">
          {t("How long")}
          <input type="number" min={1} max={365} className={`${field} num mt-1`} value={draft.amount} onChange={(e) => onChange({ ...draft, amount: Number(e.target.value) })} required />
        </label>
        <label className="block text-[13px] font-medium">
          {t("Unit")}
          <select className={`${field} mt-1`} value={draft.unit} onChange={(e) => onChange({ ...draft, unit: e.target.value as "minutes" | "hours" | "days" })}>
            <option value="minutes">{t("Minutes")}</option>
            <option value="hours">{t("Hours")}</option>
            <option value="days">{t("Days")}</option>
          </select>
        </label>
      </div>
    );
  if (draft.type === "email")
    return (
      <div className="space-y-2 text-[13px]">
        {draft.campaignId ? (
          <p>
            {t.rich("<a>Write the email</a> in the email editor: subject, content and a test send.", {
              a: (c) => (
                <Link href={`/campaigns/${draft.campaignId}`} className="font-semibold text-blue hover:underline">
                  {c}
                </Link>
              ),
            })}
          </p>
        ) : (
          <p className="text-muted">{t("Save this step, then open it to write the email.")}</p>
        )}
        {!ready.email && <p className="text-stamp">{t("No mail provider is connected yet. Connect one in Settings before you turn the flow on.")}</p>}
      </div>
    );
  if (draft.type === "sms" || draft.type === "whatsapp") {
    const sms = draft.type === "sms";
    return (
      <div className="space-y-2">
        <label className="block text-[13px] font-medium">
          {t("Message")}
          <textarea className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" rows={4} maxLength={1000} value={draft.text} onChange={(e) => onChange({ ...draft, text: e.target.value })} required />
        </label>
        <p className="text-xs text-muted">
          {sms
            ? t.rich("<n>{count}</n> characters. One SMS holds 160; longer texts cost more.", { count: draft.text.length, n: (c) => <span className="num">{c}</span> })
            : t.rich("<n>{count}</n> characters.", { count: draft.text.length, n: (c) => <span className="num">{c}</span> })}{" "}
          {t("Personal fields work, for example {name}, {product} with {url} for what the flow is about, and {order} with {tracking} for their order. Messages wait between 21:00 and 08:00.", {
            name: "{{first_name|there}}",
            product: "{{product}}",
            url: "{{product_url}}",
            order: "{{order_number}}",
            tracking: "{{tracking_url}}",
          })}
        </p>
        {sms && <p className="text-xs text-muted">{t("Say who you are and how to stop, for example “Reply STOP to opt out”.")}</p>}
        {!sms && <p className="text-xs text-muted">{t("WhatsApp delivers a message you start only if its text is a template approved in your Twilio account.")}</p>}
        {!(sms ? ready.sms : ready.whatsapp) && <p className="text-[13px] text-stamp">{sms ? t("No SMS sender is set up in Settings yet. Until then people skip this step.") : t("No WhatsApp sender is set up in Settings yet. Until then people skip this step.")}</p>}
      </div>
    );
  }
  if (draft.type === "push")
    return (
      <div className="space-y-3">
        <label className="block text-[13px] font-medium">
          {t("Title")}
          <input className={`${field} mt-1`} maxLength={80} value={draft.title} onChange={(e) => onChange({ ...draft, title: e.target.value })} required />
        </label>
        <label className="block text-[13px] font-medium">
          {t("Text")}
          <input className={`${field} mt-1`} maxLength={200} value={draft.text} onChange={(e) => onChange({ ...draft, text: e.target.value })} required />
        </label>
        <label className="block text-[13px] font-medium">
          {t("Opens this page when clicked")}
          <input type="url" className={`${field} num mt-1`} value={draft.url} onChange={(e) => onChange({ ...draft, url: e.target.value })} placeholder={t("https://shop.example.com/new")} required />
        </label>
        <p className="text-xs text-muted">{t("Reaches the person's browsers that agreed to notifications on your site. People without one skip this step.")}</p>
      </div>
    );
  if (draft.type !== "check" && draft.type !== "split") return null;
  const byChance = draft.type === "split" && !!draft.percent;
  return (
    <div className="space-y-2">
      {draft.type === "split" && (
        <fieldset className="mb-3 space-y-2 text-[13px]">
          <legend className="mb-1 font-medium">{t("Who takes the yes branch")}</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="split" checked={!byChance} onChange={() => onChange({ ...draft, percent: undefined })} className="accent-blue" />
            {t("People who match a condition")}
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="split" checked={byChance} onChange={() => onChange({ ...draft, percent: 50 })} className="accent-blue" />
            {t("A random share of people")}
          </label>
        </fieldset>
      )}
      {draft.type === "split" && byChance ? (
        <label className="block text-[13px] font-medium">
          {t("Percent in the yes branch")}
          <input type="number" min={1} max={99} className={`${field} num mt-1`} value={draft.percent} onChange={(e) => onChange({ ...draft, percent: Math.min(99, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} required />
          <span className="mt-1 block text-xs font-normal text-muted">{t("Use it to compare two emails or two waits. Each step shows how many it reached; open an email's report to see its opens and clicks.")}</span>
        </label>
      ) : (
      <FilterBuilder value={draft.filter as Filter} onChange={(f) => onChange({ ...draft, filter: f })} fields={fields} />
      )}
      {!byChance && <p className="text-xs text-muted">
        {draft.type === "check"
          ? t("Looked at when the person reaches this step. People who match go on; the others leave the flow.")
          : t("Looked at when the person reaches this step. People who match take the yes branch; the others take the no branch. Add the branches' steps on the canvas.")}
      </p>}
    </div>
  );
}

export function FlowEditor({ flow, stats, counts, tags, fields, ready }: { flow: FlowView; stats: Record<string, StepStat>; counts: { held: number; entered: number; waiting: number; done: number; left: number }; tags: string[]; fields: string[]; ready: Ready }) {
  const canSend = useCan("send");
  const t = useT();
  const ask = useConfirm();
  const f = useFormat();
  const int = (n: number) => f.number(n);
  const router = useRouter();
  const [name, setName] = useState(flow.name);
  const [trigger, setTrigger] = useState(flow.trigger);
  const [steps, setSteps] = useState(flow.steps);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ addr: Addr; index: number | null; draft: StepInput } | null>(null);
  const [triggerDraft, setTriggerDraft] = useState<Trigger | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const locked = flow.status === "live";

  const save = (patch: Parameters<typeof saveFlowAction>[1], then?: () => void) =>
    start(async () => {
      const r = await saveFlowAction(flow.id, patch);
      if ("error" in r) return then ? setDialogError(r.error) : setError(r.error);
      setSteps(r.steps);
      setTrigger(r.trigger);
      setName(r.name);
      setError(null);
      setDialogError(null);
      then?.();
      router.refresh();
    });
  const close = () => (setEditing(null), setTriggerDraft(null), setDialogError(null));
  const saveStep = () => {
    if (!editing) return;
    const list = listAt(steps, editing.addr);
    const next: StepInput[] = editing.index === null ? [...list, editing.draft] : list.map((s, i) => (i === editing.index ? editing.draft : s));
    save({ steps: withList(steps, editing.addr, next) }, close);
  };
  const removeStep = async (addr: Addr, i: number) => {
    const s = listAt(steps, addr)[i];
    if (s?.type === "split" && s.yes.length + s.no.length > 0 && !(await ask(t("Remove the split with every step in its branches?"), t("Remove")))) return;
    save({ steps: withList(steps, addr, listAt(steps, addr).filter((_, j) => j !== i)) }, close);
  };
  const moveStep = (addr: Addr, i: number, by: number) => {
    const next = [...listAt(steps, addr)];
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    save({ steps: withList(steps, addr, next) });
  };
  const setStatus = async (status: "live" | "paused") => {
    // Asked before the transition: a question opened inside one would wait for it to end, and it for the answer.
    if (status === "live" && flow.transactional && !(await ask(t("This flow also reaches people who are not subscribed, without an unsubscribe link. Is everything in it about their order, and nothing in it advertising?"), t("Yes, turn on"), "plain"))) return;
    start(async () => {
      const r = await flowStatusAction(flow.id, status);
      setError("error" in r ? r.error : null);
      router.refresh();
    });
  };

  const card = "w-full max-w-[420px] rounded-xl border border-line bg-surface p-3.5 text-left shadow-[0_1px_0_rgba(20,33,61,0.06)]";
  const iconButton = "grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-mist disabled:opacity-30";
  /** One list of steps with its "Add a step" button; a split draws its two branches side by side. */
  const stepList = (list: Step[], addr: Addr) => (
    <>
      {list.map((s, i) => {
        const k = kinds[s.type];
        const d = describe(t, s, stats[s.id], flow.transactional);
        const stat = stats[s.id];
        const where = placeName(t, addr, i);
        const whereLower = placeName(t, addr, i, true);
        return (
          <li key={s.id} className="flex w-full flex-col items-center">
            <Wire />
            <div className={`${card} ${locked ? "" : "hover:border-ink/30"}`}>
              <div className="flex items-start justify-between gap-2">
                <span className={`mb-2 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs font-medium ${k.chip}`}>
                  <k.icon size={13} /> {t(k.label)}
                </span>
                {!locked && (
                  <span className="flex gap-1">
                    <button type="button" aria-label={t("Move {where} up", { where: whereLower })} disabled={pending || i === 0} onClick={() => moveStep(addr, i, -1)} className={iconButton}>
                      <ArrowUp size={14} />
                    </button>
                    <button type="button" aria-label={t("Move {where} down", { where: whereLower })} disabled={pending || i === list.length - 1} onClick={() => moveStep(addr, i, 1)} className={iconButton}>
                      <ArrowDown size={14} />
                    </button>
                  </span>
                )}
              </div>
              <p className="break-words font-semibold leading-snug">{d.title}</p>
              <p className="text-xs text-muted">{d.sub}</p>
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="num text-xs text-muted">{stat ? (stat.failed ? t("{sent} sent, {failed} failed", { sent: int(stat.sent), failed: int(stat.failed) }) : t("{sent} sent", { sent: int(stat.sent) })) : ""}</span>
                <span className="flex gap-2">
                  {s.type === "email" && (
                    <Link href={`/campaigns/${s.campaignId}`} className="text-[13px] font-semibold text-blue hover:underline">
                      {locked ? t("Open the report") : t("Write the email")}
                    </Link>
                  )}
                  {!locked && (
                    <button type="button" aria-label={t("Edit {where}", { where: whereLower })} className="text-[13px] font-semibold text-blue hover:underline" onClick={() => setEditing({ addr, index: i, draft: s })}>
                      {s.type === "email" ? t("Step") : t("Edit")}
                    </button>
                  )}
                </span>
              </div>
            </div>
            {s.type === "split" && (
              <div className="mt-0 flex w-full items-start justify-center gap-4">
                {(["yes", "no"] as const).map((branch) => (
                  <ol key={branch} aria-label={branch === "yes" ? t("{where}, yes branch", { where }) : t("{where}, no branch", { where })} className="flex min-w-[240px] flex-1 flex-col items-center">
                    <li className="flex flex-col items-center">
                      <Wire />
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${branch === "yes" ? "bg-leaf-soft text-leaf" : "bg-mist text-muted"}`}>{s.percent ? `${branch === "yes" ? s.percent : 100 - s.percent}%` : branch === "yes" ? t("Yes") : t("No")}</span>
                    </li>
                    {stepList(s[branch], [...addr, { at: i, branch }])}
                  </ol>
                ))}
              </div>
            )}
          </li>
        );
      })}
      <li className="flex w-full flex-col items-center">
        <Wire />
        {locked ? (
          <span className="flex items-center gap-1 text-xs text-muted">
            <Flag size={12} /> {addr.length ? t("Then on below") : t("End")}
          </span>
        ) : (
          <button type="button" className={quiet + " bg-surface"} onClick={() => setEditing({ addr, index: null, draft: blank[steps.length || addr.length ? "wait" : "email"]() })}>
            <Plus size={14} /> {t("Add a step")}
          </button>
        )}
      </li>
    </>
  );
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link href="/flows" aria-label={t("Back to flows")} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface hover:text-ink">
            <ArrowLeft size={17} />
          </Link>
          <input
            aria-label={t("Flow name")}
            value={name}
            disabled={locked}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name !== flow.name && save({ name })}
            className="min-w-0 rounded-lg bg-transparent px-2 py-1 font-display text-[24px] font-semibold tracking-tight hover:bg-surface focus:bg-surface disabled:hover:bg-transparent"
          />
          <Badge tone={statusLabel[flow.status][1]}>{t(statusLabel[flow.status][0])}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {locked ? (
            <button type="button" className={quiet} disabled={pending || !canSend} title={canSend ? undefined : t(SEND_ONLY)} onClick={() => setStatus("paused")}>
              {t("Pause")}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={quiet}
                disabled={pending}
                onClick={async () => {
                  if (!(await ask(counts.entered ? t("Delete this flow? {n, plural, one {# person} other {# people}} entered it. Their places and the reports of its emails go too.", { n: counts.entered }) : t("Delete this flow?"), t("Delete")))) return;
                  start(async () => {
                    await deleteFlowAction(flow.id);
                    router.push("/flows");
                  });
                }}
              >
                <Trash2 size={14} /> {t("Delete")}
              </button>
              <button type="button" className={primary} disabled={pending || !canSend} title={canSend ? undefined : t(SEND_ONLY)} onClick={() => setStatus("live")}>
                {flow.status === "paused" ? t("Turn on again") : t("Turn on")}
              </button>
            </>
          )}
        </div>
      </div>

      {flow.agentNote && (
        <p className="mb-4 rounded-lg bg-wheat-soft p-3 text-[13.5px]">
          <span className="font-semibold">{flow.agentNote}</span> {t("Read every step and each email before you turn it on.")}
        </p>
      )}
      <Problem text={error} />
      <p className="mb-4 text-[13px] text-muted">
        {locked
          ? t("This flow is live. Pause it to change it: people in it wait where they are and go on when you turn it on again.")
          : flow.status === "paused"
            ? t("Paused. Nobody enters and nobody moves on until you turn it on again.")
            : t("A draft. Nobody enters until you turn it on.")}
      </p>

      <dl className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(
          [
            [t("Entered"), counts.entered],
            [t("In it now"), counts.waiting],
            [t("Finished"), counts.done],
            [t("Left early"), counts.left],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-xl border border-line bg-surface px-4 py-3">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="num font-display text-xl font-semibold">{int(value)}</dd>
          </div>
        ))}
      </dl>

      {canBeTransactional(trigger.type) && (
        <div className="mb-3 flex items-start gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-[13px]">
          <input
            id="about-order"
            type="checkbox"
            checked={flow.transactional}
            disabled={locked || pending}
            onChange={async (e) => {
              const on = e.target.checked;
              if (on && !(await ask(t("Turn this on only for news people need about their own order, without offers or discounts. The messages then also go to people who are not subscribed or who unsubscribed, without an unsubscribe link, and do not count toward the message limit. The law in your country decides what counts as such a message."), t("It is about their order"), "plain"))) return;
              save({ transactional: on });
            }}
            className="mt-0.5 h-4 w-4 accent-blue"
          />
          <div>
            <label htmlFor="about-order" className="font-medium">
              {t("About an order")}
            </label>
            <p className="text-muted">
              {flow.transactional
                ? t("Goes to every customer, also without a subscription, and carries no unsubscribe link. SMS and WhatsApp still go only to people who agreed to them.")
                : t("Goes only to people who are subscribed. Turn it on for messages every customer waits for, such as an order confirmation.")}
            </p>
          </div>
        </div>
      )}
      {!nobodyHeldBack({ trigger, transactional: flow.transactional }) && <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line bg-surface px-4 py-3 text-[13px]">
        <label className="flex items-center gap-2 font-medium">
          {t("Hold back")}
          <select
            value={flow.holdoutPercent}
            disabled={locked || pending}
            onChange={async (e) => {
              const p = Number(e.target.value);
              if (flow.holdoutPercent && counts.held + counts.entered && !(await ask(t("Change how many are held back? The comparison below starts over."), t("Change")))) return;
              save({ holdoutPercent: p });
            }}
            className="h-8 rounded-lg border border-line bg-surface px-2 disabled:opacity-60"
          >
            {[...new Set([...HOLDOUT_CHOICES, flow.holdoutPercent])].sort((a, b) => a - b).map((p) => (
              <option key={p} value={p}>
                {p ? t("{p}% of people", { p }) : t("Nobody")}
              </option>
            ))}
          </select>
        </label>
        <span className="text-muted">{flow.holdoutPercent
            ? counts.held
              ? t("They get nothing, always the same people: {n} so far. Below you see what both groups spent.", { n: int(counts.held) })
              : t("They get nothing, always the same people. Below you see what both groups spent.")
            : t("Let a share of people get nothing, to see what this flow really adds.")}</span>
      </div>}

      <div className="canvas-dots overflow-x-auto rounded-2xl border border-line px-4 py-8">
        <ol className="mx-auto flex w-max min-w-full flex-col items-center" aria-label={t("Steps of the flow")}>
          <li className="flex w-full justify-center">
            <button type="button" disabled={locked} onClick={() => setTriggerDraft(trigger)} className={`${card} ${locked ? "" : "hover:border-ink/30"}`}>
              <span className="mb-2 inline-flex items-center gap-1.5 rounded-md bg-ink px-1.5 py-0.5 text-xs font-medium text-white">
                <Zap size={13} /> {t("Start")}
              </span>
              <p className="font-semibold leading-snug">{describeTrigger(trigger, t)}</p>
              <p className="text-xs text-muted">{onceOrAgain(t, trigger)}</p>
            </button>
          </li>
          {stepList(steps, [])}
        </ol>
      </div>

      {triggerDraft && (
        <Dialog label={t("What starts the flow")} title={t("What starts the flow")} onClose={close}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              save({ trigger: triggerDraft }, close);
            }}
          >
            <TriggerFields value={triggerDraft} onChange={setTriggerDraft} tags={tags} fields={fields} />
            {counts.entered > 0 && <p className="text-xs text-muted">{t("People already in the flow stay in it.")}</p>}
            <Problem text={dialogError} />
            <div className="flex justify-end gap-2">
              <button type="button" className={quiet} onClick={close}>
                {t("Cancel")}
              </button>
              <button type="submit" className={primary} disabled={pending}>
                {pending ? t("Saving") : t("Save")}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {editing && (
        <Dialog
          label={editing.index === null ? t("Add a step") : t("Change the step")}
          title={
            editing.index === null
              ? editing.addr.length
                ? t("Add a step to {where}", { where: branchName(t, editing.addr, true) })
                : t("Add a step")
              : t("{where}: {kind}", { where: placeName(t, editing.addr, editing.index), kind: t(kinds[editing.draft.type].label) })
          } onClose={close} wide={editing.draft.type === "check" || editing.draft.type === "split"}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              saveStep();
            }}
          >
            {editing.index === null && (
              <fieldset>
                <legend className="mb-1.5 text-[13px] font-medium">{t("What happens")}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(Object.keys(kinds) as Kind[]).filter((type) => type !== "split" || editing.addr.length < MAX_DEPTH).map((type) => {
                    const k = kinds[type];
                    const on = editing.draft.type === type;
                    return (
                      <label key={type} className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 ${on ? "border-blue ring-2 ring-blue/25" : "border-line hover:border-ink/30"}`}>
                        <input type="radio" name="kind" className="sr-only" checked={on} onChange={() => setEditing({ ...editing, draft: blank[type]() })} />
                        <span className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md ${k.chip}`}>
                          <k.icon size={13} />
                        </span>
                        <span>
                          <span className="block text-[13px] font-semibold">{t(k.label)}</span>
                          <span className="block text-xs text-muted">{t(k.about)}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}
            <StepFields draft={editing.draft} onChange={(draft) => setEditing({ ...editing, draft })} fields={fields} ready={ready} />
            <Problem text={dialogError} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              {editing.index !== null ? (
                <button type="button" className={`${quiet} text-stamp`} disabled={pending} onClick={() => removeStep(editing.addr, editing.index!)}>
                  <Trash2 size={14} /> {t("Remove step")}
                </button>
              ) : (
                <span />
              )}
              <span className="flex gap-2">
                <button type="button" className={quiet} onClick={close}>
                  {t("Cancel")}
                </button>
                {!(editing.index !== null && editing.draft.type === "email") && (
                  <button type="submit" className={primary} disabled={pending}>
                    {pending ? t("Saving") : editing.index === null ? t("Add step") : t("Save")}
                  </button>
                )}
              </span>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
