"use client";
import { useConfirm, useUnsaved } from "@/components/confirm";
import { SEND_ONLY, useCan } from "@/components/role";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { FormContent, FormGame, FormQuiz, FormTrigger } from "@/db/schema";
import { Badge, Panel } from "@/components/ui";
import { ahead, GAMES, MAX_PRIZES, odds, publicContent, withThanks, type FormSide, type SideNumbers } from "@/lib/site/form-content";
import { deleteFormAction, saveFormAction, setFormStatusAction } from "../actions";
import { CopyBox, Dialog, field, KIND_LABEL, primary, quiet } from "../forms-client";
import { useFormat, useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { QuizPanel } from "./quiz-panel";
import { WhoPanel } from "./who-panel";

type EditForm = { id: string; name: string; kind: "popup" | "slide_in" | "bar" | "embedded" | "stock"; status: "draft" | "live" | "paused"; content: FormContent; trigger: FormTrigger; tags: string[]; confirm: boolean; contentB: FormContent | null };

/** Words a form starts with when the owner turns something on, in the language of the shop's customers. The page makes them. */
export type Starts = { phoneNote: string; stepHeading: string; prizes: { label: string; code: string; weight: number }[]; quiz: FormQuiz };

const label = "mb-1 block text-[13px] font-medium";
const hint = "mt-1 block text-xs text-muted";

/** The form exactly as the site script draws it, on a stand-in page. */
function LivePreview({ form }: { form: Pick<EditForm, "id" | "kind" | "content"> }) {
  const t = useT();
  const shopPage = t("Your shop page");
  const srcDoc = useMemo(() => {
    const data = JSON.stringify({ id: form.id, kind: form.kind, content: publicContent(form.content) }).replace(/</g, "\\u003c");
    return (
      `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>` +
      `<body style="margin:0;min-height:100vh;background:#eef1f6;font-family:system-ui,sans-serif;color:#8a93a6">` +
      `<div style="padding:20px;font-size:13px">${shopPage.replace(/[<&]/g, "")}</div><div id="spot" style="padding:0 20px"></div>` +
      `<script>window.inboxmill=[["preview",${data},${form.kind === "embedded" || form.kind === "stock" ? 'document.getElementById("spot")' : "null"}]]</script>` +
      `<script src="/s.js" data-mode="preview"></script></body></html>`
    );
  }, [form.id, form.kind, form.content, shopPage]);
  return <iframe title={t("Form preview")} srcDoc={srcDoc} sandbox="allow-scripts" className={`${form.content.wheel || form.content.quiz ? "h-[700px]" : "h-[460px]"} w-full rounded-xl border border-line bg-mist`} />;
}

export function FormEditor({ form, hasProvider, test, starts, thanks, productNames }: { productNames: Record<string, string>; form: EditForm; hasProvider: boolean; /** Numbers of a running A/B test. */ test: Record<FormSide, SideNumbers> | null; starts: Starts; /** The thank-you words a form starts with, in every language. */ thanks: { confirm: string; done: string }[] }) {
  const canSend = useCan("send");
  const t = useT();
  const ask = useConfirm();
  const router = useRouter();
  const [name, setName] = useState(form.name);
  const [contentA, setContentA] = useState(form.content);
  const [contentB, setContentB] = useState(form.contentB);
  const [side, setSide] = useState<FormSide>("a");
  // Everything below works on the version that is on screen.
  const onB = side === "b" && !!contentB;
  const content = onB ? contentB : contentA;
  const setContent = (v: FormContent) => (onB ? setContentB(v) : setContentA(v));
  const [trigger, setTrigger] = useState(form.trigger);
  const [tags, setTags] = useState(form.tags.join(", "));
  const [confirm, setConfirm] = useState(form.confirm);
  const [status, setStatus] = useState(form.status);
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [deleting, setDeleting] = useState(false);

  useUnsaved(!saved);

  const touch = <T,>(set: (v: T) => void) => (v: T) => (set(v), setSaved(false));
  const c = <K extends keyof FormContent>(k: K, v: FormContent[K]) => touch(setContent)({ ...content, [k]: v });
  const switchConfirm = (on: boolean) => {
    touch(setConfirm)(on);
    setContentA((v) => withThanks(v, on, thanks));
    setContentB((v) => v && withThanks(v, on, thanks));
  };
  const setTriggerField = <K extends keyof FormTrigger>(k: K, v: FormTrigger[K]) => touch(setTrigger)({ ...trigger, [k]: v });
  const overlay = form.kind !== "embedded" && form.kind !== "stock";

  const save = async (v: { a: FormContent; b: FormContent | null } = { a: contentA, b: contentB }) => {
    const r = await saveFormAction(form.id, { name, content: v.a, contentB: v.b, trigger, tags: tags.split(",").map((x) => x.trim()).filter(Boolean), confirm });
    if ("error" in r) {
      setError(r.error);
      return false;
    }
    setError(null);
    setSaved(true);
    // A test that just began has numbers to show.
    if (!!v.b !== !!form.contentB) router.refresh();
    return true;
  };
  const endTest = async (winner: FormSide) => {
    if (!contentB || !(await ask(winner === "a" ? t("End the test and show version A to everyone? The other version is deleted.") : t("End the test and show version B to everyone? The other version is deleted."), t("End the test")))) return;
    const a = winner === "b" ? contentB : contentA;
    start(async () => {
      if (!(await save({ a, b: null }))) return;
      setContentA(a);
      setContentB(null);
      setSide("a");
      router.refresh();
    });
  };
  const go = (next: "live" | "paused") =>
    start(async () => {
      if (!(await save())) return;
      const r = await setFormStatusAction(form.id, next);
      if ("error" in r) setError(r.error);
      else setStatus(next);
      router.refresh();
    });

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex flex-wrap items-center gap-3 font-display text-[26px] font-semibold leading-tight tracking-tight">
          {name || t("Untitled form")}
          <Badge tone={status === "live" ? "leaf" : status === "paused" ? "wheat" : "grey"}>{status === "live" ? t("Live") : status === "paused" ? t("Paused") : t("Draft")}</Badge>
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted" aria-live="polite">{saved ? t("Saved") : t("Not saved yet")}</span>
          <button disabled={pending || saved} onClick={() => start(async () => void (await save()))} className={quiet}>{t("Save")}</button>
          {status === "live" ? (
            <button disabled={pending || !canSend} title={canSend ? undefined : t(SEND_ONLY)} onClick={() => go("paused")} className={quiet}>{t("Pause")}</button>
          ) : (
            <button disabled={pending || !canSend} title={canSend ? undefined : t(SEND_ONLY)} onClick={() => go("live")} className={primary}>{t("Go live")}</button>
          )}
        </div>
      </div>
      {error && <p role="alert" className="mb-4 rounded-xl border border-stamp/30 bg-stamp-soft px-4 py-3 text-[13px] text-stamp">{error}</p>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <div className="space-y-5">
          <TestPanel
            running={!!contentB}
            numbers={form.contentB ? test : null}
            side={onB ? "b" : "a"}
            onSide={setSide}
            onStart={() => {
              touch(setContentB)(contentA);
              setSide("b");
            }}
            onEnd={endTest}
            pending={pending}
          />
          <Panel title={contentB ? (onB ? t("Words, version B") : t("Words, version A")) : t("Words")}>
            <div className="space-y-4">
              <label className="block">
                <span className={label}>{t("Name")}</span>
                <input value={name} onChange={(e) => touch(setName)(e.target.value)} maxLength={120} className={field} />
                <span className={hint}>{t("Only you see this. Kind: {kind}.", { kind: t(KIND_LABEL[form.kind]) })}</span>
              </label>
              <label className="block">
                <span className={label}>{t("Heading")}</span>
                <input value={content.heading} onChange={(e) => c("heading", e.target.value)} maxLength={120} className={field} />
              </label>
              <label className="block">
                <span className={label}>{t("Text")}</span>
                <textarea value={content.text} onChange={(e) => c("text", e.target.value)} maxLength={500} rows={3} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" />
              </label>
              <label className="block">
                <span className={label}>{t("Button")}</span>
                <input value={content.button} onChange={(e) => c("button", e.target.value)} maxLength={40} className={field} />
              </label>
              <label className="block">
                <span className={label}>{t("Message after signing up")}</span>
                <input value={content.success} onChange={(e) => c("success", e.target.value)} maxLength={300} className={field} />
              </label>
              <label className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" checked={content.askFirstName} onChange={(e) => c("askFirstName", e.target.checked)} className="accent-blue" />
                {t("Also ask for the first name")}
              </label>
              <label className="flex items-center gap-2 text-[13px]">
                <input
                  type="checkbox"
                  checked={!!content.askPhone}
                  onChange={(e) => touch(setContent)({ ...content, askPhone: e.target.checked, phoneNote: content.phoneNote || starts.phoneNote, phoneChannels: content.phoneChannels?.length ? content.phoneChannels : ["sms"] })}
                  className="accent-blue"
                />
                {t("Also ask for a phone number")}
              </label>
              {content.askPhone && (
                <div className="space-y-3 border-l-2 border-line pl-4">
                  <label className="block">
                    <span className={label}>{t("What they agree to")}</span>
                    <textarea value={content.phoneNote ?? ""} onChange={(e) => c("phoneNote", e.target.value)} maxLength={300} rows={2} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" />
                    <span className={hint}>{t("Shown under the field. Giving a number counts as a yes to exactly this, so name your shop and what you send. The number is optional for the visitor.")}</span>
                  </label>
                  <fieldset className="flex gap-4 text-[13px]">
                    <legend className={label}>{t("The yes covers")}</legend>
                    {(["sms", "whatsapp"] as const).map((k) => (
                      <label key={k} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={!!content.phoneChannels?.includes(k)}
                          onChange={(e) => c("phoneChannels", e.target.checked ? [...(content.phoneChannels ?? []), k] : (content.phoneChannels ?? []).filter((x) => x !== k))}
                          className="accent-blue"
                        />
                        {k === "sms" ? "SMS" : "WhatsApp"}
                      </label>
                    ))}
                  </fieldset>
                </div>
              )}
              {(content.askFirstName || content.askPhone) && (
                <label className="flex items-start gap-2 text-[13px]">
                  <input type="checkbox" checked={!!content.steps} onChange={(e) => c("steps", e.target.checked)} className="mt-0.5 accent-blue" />
                  <span>
                    {t("Ask for the email first, the rest on a second step")}
                    <span className="block text-xs text-muted">{t("The email is saved before the second step, so nobody is lost there.")}</span>
                  </span>
                </label>
              )}
              {content.steps && (content.askFirstName || content.askPhone) && (
                <label className="block">
                  <span className={label}>{t("Heading of the second step")}</span>
                  <input value={content.stepHeading ?? ""} placeholder={starts.stepHeading} onChange={(e) => c("stepHeading", e.target.value)} maxLength={120} className={field} />
                </label>
              )}
            </div>
          </Panel>

          {form.kind !== "bar" && form.kind !== "stock" && (
            <>
              <PrizePanel value={content.wheel ?? null} onChange={(v) => touch(setContent)({ ...content, wheel: v, quiz: v ? null : content.quiz })} startPrizes={starts.prizes} />
              <QuizPanel value={content.quiz ?? null} onChange={(v) => touch(setContent)({ ...content, quiz: v, wheel: v ? null : content.wheel })} start={starts.quiz} names={productNames} />
            </>
          )}

          <Panel title={t("Colours")}>
            <div className="grid grid-cols-3 gap-3">
              {([["background", t("Background")], ["ink", t("Text")], ["accent", t("Button")]] as const).map(([k, l]) => (
                <label key={k} className="block">
                  <span className={label}>{l}</span>
                  <input type="color" value={content[k]} onChange={(e) => c(k, e.target.value)} className="h-9 w-full cursor-pointer rounded-lg border border-line bg-surface p-1" />
                </label>
              ))}
            </div>
          </Panel>

          {overlay && (
            <Panel title={t("When it shows")}>
              <div className="space-y-4">
                <label className="block">
                  <span className={label}>{t("Show it")}</span>
                  <select value={trigger.when} onChange={(e) => setTriggerField("when", e.target.value as FormTrigger["when"])} className={field}>
                    <option value="delay">{t("After some seconds on the page")}</option>
                    <option value="scroll">{t("After scrolling down")}</option>
                    <option value="exit">{t("When the visitor is about to leave")}</option>
                  </select>
                </label>
                {trigger.when === "delay" && (
                  <label className="block">
                    <span className={label}>{t("Seconds")}</span>
                    <input type="number" min={0} max={600} value={trigger.seconds} onChange={(e) => setTriggerField("seconds", Math.max(0, Math.min(600, Math.round(Number(e.target.value) || 0))))} className={field} />
                  </label>
                )}
                {trigger.when === "scroll" && (
                  <label className="block">
                    <span className={label}>{t("How far down the page, in percent")}</span>
                    <input type="number" min={1} max={100} value={trigger.percent} onChange={(e) => setTriggerField("percent", Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1))))} className={field} />
                  </label>
                )}
                {trigger.when === "exit" && <p className="text-xs text-muted">{t("On phones and tablets there is no sign of leaving, so it shows after 30 seconds there.")}</p>}
                <label className="block">
                  <span className={label}>{t("Only on pages whose address contains")}</span>
                  <input value={trigger.pages} onChange={(e) => setTriggerField("pages", e.target.value)} maxLength={200} placeholder={t("Every page")} className={field} />
                  <span className={hint}>{t("For example /teas. Use * for “anything”, as in /teas/*/reviews.")}</span>
                </label>
                <label className="block">
                  <span className={label}>{t("After someone closes it, wait this many days")}</span>
                  <input type="number" min={0} max={365} value={trigger.againAfterDays} onChange={(e) => setTriggerField("againAfterDays", Math.max(0, Math.min(365, Math.round(Number(e.target.value) || 0))))} className={field} />
                  <span className={hint}>{t("Someone who signed up never sees it again in that browser.")}</span>
                </label>
                <label className="block">
                  <span className={label}>{t("Tab that stays after closing")}</span>
                  <input value={content.teaser ?? ""} onChange={(e) => c("teaser", e.target.value)} maxLength={40} placeholder={t("No tab")} className={field} />
                  <span className={hint}>{t("A few words, for example “10% off”. They stay in the corner and open the form again.")}</span>
                </label>
              </div>
            </Panel>
          )}

          {overlay && <WhoPanel value={trigger.who ?? {}} onChange={(w) => setTriggerField("who", w)} />}

          <Panel title={t("What happens to a signup")}>
            <div className="space-y-4">
              <label className="flex items-start gap-2 text-[13px]">
                <input type="checkbox" checked={confirm} onChange={(e) => switchConfirm(e.target.checked)} className="mt-0.5 accent-blue" />
                <span>
                  <span className="font-medium">{t("Confirm by email")}</span>
                  <span className="block text-xs text-muted">{t("A new person gets one email with a button and is subscribed only after pressing it. This keeps typos, bots and other people’s addresses off your list.")}</span>
                  {confirm && !hasProvider && <span className="mt-1 block text-xs text-stamp">{t("Connect a mail provider in Settings before going live, or switch this off.")}</span>}
                </span>
              </label>
              <label className="block">
                <span className={label}>{t("Tags to add")}</span>
                <input value={tags} onChange={(e) => touch(setTags)(e.target.value)} placeholder={t("newsletter, popup")} className={field} />
                <span className={hint}>{t("Separate tags with commas.")}</span>
              </label>
            </div>
          </Panel>

          {form.kind === "embedded" && (
            <Panel title={t("Where it sits")}>
              <CopyBox label={t("Paste this where the form should appear")} text={`<div data-inboxmill-form="${form.id}"></div>`} />
              <p className="mt-2 text-xs text-muted">{t("The page also needs the Inboxmill script (Forms → Add to your site).")}</p>
            </Panel>
          )}

          {form.kind === "stock" && (
            <Panel title={t("Where it sits")}>
              <CopyBox label={t("Paste this into your product page")} text={`<div data-inboxmill-form="${form.id}"></div>`} />
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-muted">
                <li>{t.rich("It shows itself only when the page says the product is sold out. WooCommerce and most Shopify themes say so by themselves; otherwise add <code>data-sold-out</code> to the tag.", { code: (c) => <code>{c}</code> })}</li>
                <li>{t("The page also needs the Inboxmill script (Forms → Add to your site).")}</li>
                <li>{t.rich("The email itself comes from a flow that starts with “A product is back in stock”. <a>Make one in Flows</a>.", { a: (c) => <a href="/flows" className="underline">{c}</a> })}</li>
                <li>{t("Works with WooCommerce and Shopify shops, which report their stock.")}</li>
              </ul>
            </Panel>
          )}

          <button onClick={() => setDeleting(true)} className="text-[13px] font-semibold text-stamp hover:underline">{t("Delete this form")}</button>
        </div>

        <div className="lg:sticky lg:top-6 lg:self-start">
          <LivePreview key={onB ? "b" : "a"} form={{ id: form.id, kind: form.kind, content }} />
          <p className="mt-2 text-xs text-muted">{t("This is the real form. Try it: nothing is sent from the preview.")}</p>
        </div>
      </div>

      {deleting && (
        <Dialog label={t("Delete form")} title={name ? t("Delete {name}?", { name }) : t("Delete this form?")} onClose={() => setDeleting(false)}>
          <p className="text-[13px] text-muted">{t("The form disappears from your site at once. People who signed up through it stay in your audience. This cannot be undone.")}</p>
          <div className="flex gap-2">
            <button
              disabled={pending}
              onClick={() => start(async () => (await deleteFormAction(form.id), router.push("/forms")))}
              className="inline-flex h-9 items-center rounded-lg bg-stamp px-3.5 text-[13px] font-semibold text-white disabled:opacity-50"
            >
              {pending ? t("Deleting") : t("Delete form")}
            </button>
            <button type="button" onClick={() => setDeleting(false)} className={quiet}>{t("Keep it")}</button>
          </div>
        </Dialog>
      )}
    </>
  );
}


/** Two versions of the form, half the visitors each. */
function TestPanel({ running, numbers, side, onSide, onStart, onEnd, pending }: { running: boolean; numbers: Record<FormSide, SideNumbers> | null; side: FormSide; onSide: (s: FormSide) => void; onStart: () => void; onEnd: (winner: FormSide) => void; pending: boolean }) {
  const t = useT();
  const f = useFormat();
  const rate = (n: SideNumbers) => (n.views ? f.percent(n.signups / n.views, 1) : "–");
  const int = (n: number) => f.number(n);
  if (!running)
    return (
      <Panel title={t("A/B test")}>
        <p className="text-[13px] text-muted">{t("Show two versions of this form, half of the visitors each, and keep the one that gets more signups. Version B starts as a copy.")}</p>
        <button type="button" className={`${quiet} mt-3`} onClick={onStart}>
          {t("Add version B")}
        </button>
      </Panel>
    );
  const lead = numbers ? ahead(numbers.a, numbers.b) : null;
  return (
    <Panel title={t("A/B test")}>
      <div className="inline-flex rounded-lg bg-mist p-0.5" role="radiogroup" aria-label={t("Version")}>
        {(["a", "b"] as const).map((s) => (
          <button key={s} type="button" role="radio" aria-checked={side === s} onClick={() => onSide(s)} className={`rounded-md px-3 py-1 text-xs font-semibold ${side === s ? "bg-surface shadow-sm" : "text-muted"}`}>
            {s === "a" ? t("Version A") : t("Version B")}
          </button>
        ))}
      </div>
      {numbers ? (
        <>
          <dl className="num mt-3 grid grid-cols-2 gap-3 text-[13px]">
            {(["a", "b"] as const).map((s) => (
              <div key={s} className="rounded-lg border border-line p-3">
                <dt className="text-xs text-muted">{s === "a" ? t("Version A") : t("Version B")}</dt>
                <dd className="font-display text-lg font-semibold">{rate(numbers[s])}</dd>
                <dd className="text-xs text-muted">
                  {t("{signups} of {views} signed up", { signups: int(numbers[s].signups), views: int(numbers[s].views) })}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-muted">{lead === "a"
              ? t("Version A is ahead by more than chance usually explains.")
              : lead === "b"
                ? t("Version B is ahead by more than chance usually explains.")
                : t("Too early to say which is better. Give it at least 100 visitors each.")}{" "}
            {t("Only visitors who agreed to cookies are counted. Changing a version during the test keeps its numbers, so for a fair result end the test and start a new one.")}</p>
        </>
      ) : (
        <p className="mt-3 text-xs text-muted">{t("Save the form to start the test.")}</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={pending} className={quiet} onClick={() => onEnd("a")}>
          {t("Keep A")}
        </button>
        <button type="button" disabled={pending} className={quiet} onClick={() => onEnd("b")}>
          {t("Keep B")}
        </button>
      </div>
    </Panel>
  );
}

const GAME_LABEL: Record<FormGame, string> = { wheel: m("Wheel"), scratch: m("Scratch card"), gift: m("Gift box") };
/** Everyone who signs up plays once and gets one of these. */
function PrizePanel({ value, onChange, startPrizes }: { value: FormContent["wheel"]; onChange: (v: FormContent["wheel"]) => void; startPrizes: Starts["prizes"] }) {
  const t = useT();
  const f = useFormat();
  const prizes = value?.prizes ?? [];
  const chance = odds(prizes);
  const set = (i: number, p: Partial<(typeof prizes)[number]>) => onChange({ ...value, prizes: prizes.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  return (
    <Panel title={t("Prizes")}>
      <label className="flex items-start gap-2 text-[13px]">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? { prizes: startPrizes } : null)} className="mt-0.5 accent-blue" />
        <span>
          {t("Let people win something when they sign up")}
          <span className="block text-xs text-muted">{t("Each person gets one prize, drawn by Inboxmill. Signing up again shows the same one.")}</span>
        </span>
      </label>
      {value && (
        <div className="mt-4 space-y-3">
          <div className="inline-flex rounded-lg bg-mist p-0.5" role="radiogroup" aria-label={t("Game")}>
            {GAMES.map((g) => (
              <button key={g} type="button" role="radio" aria-checked={(value.game ?? "wheel") === g} onClick={() => onChange({ ...value, game: g })} className={`rounded-md px-3 py-1 text-xs font-semibold ${(value.game ?? "wheel") === g ? "bg-surface shadow-sm" : "text-muted"}`}>
                {t(GAME_LABEL[g])}
              </button>
            ))}
          </div>
          {prizes.map((p, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_64px_auto] items-end gap-2">
              <label className="block text-xs font-medium">
                {t("Prize {n}", { n: i + 1 })}
                <input className={`${field} mt-1`} value={p.label} maxLength={40} onChange={(e) => set(i, { label: e.target.value })} />
              </label>
              <label className="block text-xs font-medium">
                {t("Code")}
                <input className={`${field} mt-1`} value={p.code ?? ""} maxLength={60} placeholder={t("None")} onChange={(e) => set(i, { code: e.target.value })} aria-label={t("Code of prize {n}", { n: i + 1 })} />
              </label>
              <label className="block text-xs font-medium">
                {t("Weight")}
                <input type="number" min={0} max={100} className={`${field} num mt-1`} value={p.weight} onChange={(e) => set(i, { weight: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) })} aria-label={t("Weight of prize {n}", { n: i + 1 })} />
              </label>
              <div className="flex h-9 items-center gap-2">
                <span className="num w-10 text-right text-xs text-muted">{f.percent(chance[i] / 100, 0)}</span>
                <button type="button" disabled={prizes.length <= 2} aria-label={t("Remove prize {n}", { n: i + 1 })} onClick={() => onChange({ ...value, prizes: prizes.filter((_, j) => j !== i) })} className="text-xs font-semibold text-stamp hover:underline disabled:opacity-40">
                  {t("Remove")}
                </button>
              </div>
            </div>
          ))}
          {prizes.length < MAX_PRIZES && (
            <button type="button" className={quiet} onClick={() => onChange({ ...value, prizes: [...prizes, { label: "", code: "", weight: 1 }] })}>
              {t("Add a prize")}
            </button>
          )}
          <p className="text-xs text-muted">
            {t("Make the codes in your shop first: Inboxmill only shows them. In emails, {prize} and {code} repeat what someone won. Many countries have rules for prize draws, so check yours.", {
              prize: "{{fields.wheel_prize}}",
              code: "{{fields.wheel_code}}",
            })}
          </p>
        </div>
      )}
    </Panel>
  );
}
