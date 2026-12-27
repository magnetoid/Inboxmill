"use client";
import { useConfirm } from "@/components/confirm";
import { SEND_ONLY, useCan } from "@/components/role";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Flag, Plus, Trash2, Trophy, Zap } from "lucide-react";
import { Badge, type Tone } from "@/components/ui";
import { aboutOf, canBeTransactional, describeTrigger, MAX_DEPTH, nobodyHeldBack, type FlowStatus, type Rules, type SplitTest, type Step, type Trigger } from "@/lib/flows/types";
import type { StepInput, StepStat } from "@/lib/flows/service";
import { Dialog, primary, quiet } from "../../forms/forms-client";
import { onceOrAgain, TriggerFields } from "../flows-client";
import { HOLDOUT_CHOICES } from "@/lib/campaigns/holdout-types";
import { campaignControlAction } from "../../campaigns/actions";
import { deleteFlowAction, flowStatusAction, restartTestAction, saveFlowAction } from "../actions";
import { PeopleDialog } from "./people-dialog";
import { RulesPanel } from "./rules-panel";
import { StepFields } from "./step-fields";
import { blank, describe, GROUPS, kinds, type Options, type Ready } from "./steps";
import { useFormat, useT } from "@/components/i18n";
import { showMessage } from "@/lib/campaigns/messages";
import { m, type T } from "@/lib/i18n/translate";

type FlowView = { id: string; name: string; status: FlowStatus; trigger: Trigger; steps: Step[]; agentNote?: string | null; holdoutPercent: number; transactional: boolean; rules: Rules };
const statusLabel: Record<FlowStatus, [string, Tone]> = { live: [m("Live"), "leaf"], paused: [m("Paused"), "wheat"], draft: [m("Draft"), "grey"] };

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
const Wire = () => <div className="mx-auto h-5 w-px bg-[#b3bdcd]" />;
const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="text-[13px] text-stamp">
      {text}
    </p>
  ) : null;

/** How a test of two ways stands, or who won. Yes is the first branch. */
function TestResult({ test, settings, where, pending, onRestart }: { test: NonNullable<StepStat["test"]>; settings: SplitTest; where: string; pending: boolean; onRestart: () => void }) {
  const t = useT();
  const f = useFormat();
  const canSend = useCan("send");
  const side = (s: { people: number; good: number }) => {
    const v = { good: s.good, people: s.people, share: s.people ? f.percent(s.good / s.people) : "–" };
    return settings.metric === "orders"
      ? t("{good, number} of {people, number} ordered ({share})", v)
      : settings.metric === "clicks"
        ? t("{good, number} of {people, number} clicked ({share})", v)
        : t("{good, number} of {people, number} opened ({share})", v);
  };
  return (
    <div className="mt-2.5 space-y-1 rounded-lg bg-mist px-3 py-2 text-xs">
      <p className="flex items-center gap-1.5 font-semibold" role="status">
        {test.winner && <Trophy size={13} className="text-leaf" />}
        {test.winner === "yes" ? t("The yes branch won. Everyone new takes it.") : test.winner === "no" ? t("The no branch won. Everyone new takes it.") : t("The test is running")}
      </p>
      <p className="num text-muted">{t("Yes: {result}", { result: side(test.counts.yes) })}</p>
      <p className="num text-muted">{t("No: {result}", { result: side(test.counts.no) })}</p>
      {!test.winner && <p className="text-muted">{t("Needs at least {n, number} people in each, three days after the split.", { n: settings.people })}</p>}
      <button type="button" className="font-semibold text-blue hover:underline disabled:opacity-50" disabled={pending || !canSend} title={canSend ? undefined : t(SEND_ONLY)} aria-label={t("Start the test at {where} over", { where })} onClick={onRestart}>
        {t("Start over")}
      </button>
    </div>
  );
}

/** The email of a live flow is paused, which the flow itself does not show. */
function StoppedEmail({ stopped, where, pending, onResume }: { stopped: NonNullable<StepStat["stopped"]>; where: string; pending: boolean; onResume: () => void }) {
  const t = useT();
  const canSend = useCan("send");
  return (
    <div role="alert" className="mt-2.5 space-y-1 rounded-lg bg-stamp-soft px-3 py-2 text-xs">
      <p className="font-semibold text-stamp">{t("This email is paused while the flow goes on. People move to the next steps without it.")}</p>
      {stopped.reason && <p className="break-words">{t("{reason} Check the mail provider in Settings, then resume.", { reason: showMessage(t, stopped.reason) })}</p>}
      {stopped.queued > 0 && <p>{t("{n, plural, one {# person waits} other {# people wait}} for it. Resuming sends it right away.", { n: stopped.queued })}</p>}
      <button type="button" className="font-semibold text-blue hover:underline disabled:opacity-50" disabled={pending || !canSend} title={canSend ? undefined : t(SEND_ONLY)} aria-label={t("Resume the email at {where}", { where })} onClick={onResume}>
        {t("Resume")}
      </button>
    </div>
  );
}

export function FlowEditor({ flow, stats, counts, tags, fields, ready, options, currency, shop }: { flow: FlowView; stats: Record<string, StepStat>; counts: { held: number; entered: number; waiting: number; done: number; left: number }; tags: string[]; fields: string[]; ready: Ready; options: Options; currency: string; shop: boolean }) {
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
  /** The step whose waiting people are shown. */
  const [people, setPeople] = useState<{ stepId: string; where: string } | null>(null);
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

  const restart = async (stepId: string) => {
    if (!(await ask(t("Start the test over? What was counted so far is forgotten, and people are divided again."), t("Start over"), "plain"))) return;
    start(async () => {
      await restartTestAction(flow.id, stepId);
      router.refresh();
    });
  };
  const resume = (campaignId: string) =>
    start(async () => {
      const r = await campaignControlAction(campaignId, "resume");
      setError("error" in r ? r.error : null);
      router.refresh();
    });
  /** What a step did, in a few words each. */
  const numbers = (s: Step, st: StepStat | undefined): string[] => {
    if (!st) return [];
    if (s.type === "split") return [t("{yes} yes, {no} no", { yes: int(st.yes), no: int(st.no) })];
    if (s.type === "until") return [t("{came} came, {yes} did it, {no} did not", { came: int(st.came), yes: int(st.yes), no: int(st.no) })];
    if (!["email", "sms", "whatsapp", "push", "notify", "webhook"].includes(s.type)) return [t("{n} came", { n: int(st.came) })];
    const sent = st.failed ? t("{sent} sent, {failed} failed", { sent: int(st.sent), failed: int(st.failed) }) : t("{sent} sent", { sent: int(st.sent) });
    if (s.type !== "email" || !st.sent) return [sent];
    return [
      sent,
      t("{share} opened", { share: f.percent(st.opened / st.sent, 0) }),
      t("{share} clicked", { share: f.percent(st.clicked / st.sent, 0) }),
      ...(st.orders ? [t("{amount} from {n, plural, one {# order} other {# orders}}", { amount: f.money(st.revenueCents, currency), n: st.orders })] : []),
    ];
  };

  const card = "w-full max-w-[420px] rounded-xl border border-line bg-surface p-3.5 text-left shadow-[0_1px_0_rgba(20,33,61,0.06)]";
  const iconButton = "grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-mist disabled:opacity-30";
  /** One list of steps with its "Add a step" button; a split draws its two branches side by side. */
  const stepList = (list: Step[], addr: Addr) => (
    <>
      {list.map((s, i) => {
        const k = kinds[s.type];
        const d = describe(t, f, s, stats[s.id], { ...options, everyone: flow.transactional });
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
                <span className="num flex flex-wrap gap-x-2.5 text-xs text-muted">
                  {numbers(s, stat).map((n) => (
                    <span key={n}>{n}</span>
                  ))}
                  {!!stat?.waiting && (
                    <button type="button" className="font-semibold text-blue hover:underline" aria-label={t("Who waits at {where}", { where: whereLower })} onClick={() => setPeople({ stepId: s.id, where })}>
                      {t("{n} waiting", { n: int(stat.waiting) })}
                    </button>
                  )}
                </span>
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
              {s.type === "email" && stat?.stopped && <StoppedEmail stopped={stat.stopped} where={whereLower} pending={pending} onResume={() => resume(s.campaignId)} />}
              {s.type === "split" && s.test && stat?.test && <TestResult test={stat.test} settings={s.test} where={whereLower} pending={pending} onRestart={() => restart(s.id)} />}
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
          <button type="button" className={quiet + " bg-surface"} onClick={() => setEditing({ addr, index: null, draft: blank[steps.length || addr.length ? "wait" : "email"](options) })}>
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

      <RulesPanel rules={flow.rules} trigger={trigger} fields={fields} locked={locked} pending={pending} error={dialogError} onSave={(rules, done) => save({ rules }, done)} onClose={() => setDialogError(null)} />

      <div className="canvas-dots overflow-x-auto rounded-2xl border border-line px-4 py-8">
        <ol className="mx-auto flex w-max min-w-full flex-col items-center" aria-label={t("Steps of the flow")}>
          <li className="flex w-full justify-center">
            <button type="button" disabled={locked} onClick={() => setTriggerDraft(trigger)} className={`${card} ${locked ? "" : "hover:border-ink/30"}`}>
              <span className="mb-2 inline-flex items-center gap-1.5 rounded-md bg-ink px-1.5 py-0.5 text-xs font-medium text-white">
                <Zap size={13} /> {t("Start")}
              </span>
              <p className="font-semibold leading-snug">{describeTrigger(trigger, t)}</p>
              {!flow.rules.again && <p className="text-xs text-muted">{onceOrAgain(t, trigger)}</p>}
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
            <TriggerFields value={triggerDraft} onChange={setTriggerDraft} tags={tags} fields={fields} shop={shop} />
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

      {people && <PeopleDialog flowId={flow.id} stepId={people.stepId} where={people.where} total={stats[people.stepId]?.waiting ?? 0} onClose={() => setPeople(null)} />}

      {editing && (
        <Dialog
          label={editing.index === null ? t("Add a step") : t("Change the step")}
          title={
            editing.index === null
              ? editing.addr.length
                ? t("Add a step to {where}", { where: branchName(t, editing.addr, true) })
                : t("Add a step")
              : t("{where}: {kind}", { where: placeName(t, editing.addr, editing.index), kind: t(kinds[editing.draft.type].label) })
          } onClose={close} wide={editing.index === null || editing.draft.type === "check" || editing.draft.type === "split"}>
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
                <div className="space-y-3">
                  {GROUPS.map(([group, list]) => (
                    <div key={group}>
                      <p className="mb-1 text-xs text-muted">{t(group)}</p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {list.filter((type) => type !== "split" || editing.addr.length < MAX_DEPTH).map((type) => {
                          const k = kinds[type];
                          const on = editing.draft.type === type;
                          return (
                            <label key={type} className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 ${on ? "border-blue ring-2 ring-blue/25" : "border-line hover:border-ink/30"}`}>
                              <input type="radio" name="kind" className="sr-only" checked={on} onChange={() => setEditing({ ...editing, draft: blank[type](options) })} />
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
                    </div>
                  ))}
                </div>
              </fieldset>
            )}
            <StepFields draft={editing.draft} onChange={(draft) => setEditing({ ...editing, draft })} fields={fields} tags={tags} ready={ready} options={options} can={aboutOf(trigger.type)} />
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
