"use client";
import { SEND_ONLY, useCan } from "@/components/role";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { FormContent, FormTrigger } from "@/db/schema";
import { Badge, Panel } from "@/components/ui";
import { deleteFormAction, saveFormAction, setFormStatusAction } from "../actions";
import { CopyBox, Dialog, field, KIND_LABEL, primary, quiet } from "../forms-client";

type EditForm = { id: string; name: string; kind: "popup" | "slide_in" | "bar" | "embedded" | "stock"; status: "draft" | "live" | "paused"; content: FormContent; trigger: FormTrigger; tags: string[]; confirm: boolean };

const label = "mb-1 block text-[13px] font-medium";
const PHONE_NOTE = "By giving your number you agree to get offers by text message. Reply STOP to stop.";
const hint = "mt-1 block text-xs text-muted";

/** The form exactly as the site script draws it, on a stand-in page. */
function LivePreview({ form }: { form: Pick<EditForm, "id" | "kind" | "content"> }) {
  const srcDoc = useMemo(() => {
    const data = JSON.stringify({ id: form.id, kind: form.kind, content: form.content }).replace(/</g, "\\u003c");
    return (
      `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>` +
      `<body style="margin:0;min-height:100vh;background:#eef1f6;font-family:system-ui,sans-serif;color:#8a93a6">` +
      `<div style="padding:20px;font-size:13px">Your shop page</div><div id="spot" style="padding:0 20px"></div>` +
      `<script>window.inboxmill=[["preview",${data},${form.kind === "embedded" || form.kind === "stock" ? 'document.getElementById("spot")' : "null"}]]</script>` +
      `<script src="/s.js" data-mode="preview"></script></body></html>`
    );
  }, [form.id, form.kind, form.content]);
  return <iframe title="Form preview" srcDoc={srcDoc} sandbox="allow-scripts" className="h-[460px] w-full rounded-xl border border-line bg-mist" />;
}

export function FormEditor({ form, hasProvider }: { form: EditForm; hasProvider: boolean }) {
  const canSend = useCan("send");
  const router = useRouter();
  const [name, setName] = useState(form.name);
  const [content, setContent] = useState(form.content);
  const [trigger, setTrigger] = useState(form.trigger);
  const [tags, setTags] = useState(form.tags.join(", "));
  const [confirm, setConfirm] = useState(form.confirm);
  const [status, setStatus] = useState(form.status);
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [deleting, setDeleting] = useState(false);

  const touch = <T,>(set: (v: T) => void) => (v: T) => (set(v), setSaved(false));
  const c = <K extends keyof FormContent>(k: K, v: FormContent[K]) => touch(setContent)({ ...content, [k]: v });
  const t = <K extends keyof FormTrigger>(k: K, v: FormTrigger[K]) => touch(setTrigger)({ ...trigger, [k]: v });
  const overlay = form.kind !== "embedded" && form.kind !== "stock";

  const save = async () => {
    const r = await saveFormAction(form.id, { name, content, trigger, tags: tags.split(",").map((x) => x.trim()).filter(Boolean), confirm });
    if ("error" in r) {
      setError(r.error);
      return false;
    }
    setError(null);
    setSaved(true);
    return true;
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
          {name || "Untitled form"}
          <Badge tone={status === "live" ? "leaf" : status === "paused" ? "wheat" : "grey"}>{status === "live" ? "Live" : status === "paused" ? "Paused" : "Draft"}</Badge>
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted" aria-live="polite">{saved ? "Saved" : "Not saved yet"}</span>
          <button disabled={pending || saved} onClick={() => start(async () => void (await save()))} className={quiet}>Save</button>
          {status === "live" ? (
            <button disabled={pending || !canSend} title={canSend ? undefined : SEND_ONLY} onClick={() => go("paused")} className={quiet}>Pause</button>
          ) : (
            <button disabled={pending || !canSend} title={canSend ? undefined : SEND_ONLY} onClick={() => go("live")} className={primary}>Go live</button>
          )}
        </div>
      </div>
      {error && <p role="alert" className="mb-4 rounded-xl border border-stamp/30 bg-stamp-soft px-4 py-3 text-[13px] text-stamp">{error}</p>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <div className="space-y-5">
          <Panel title="Words">
            <div className="space-y-4">
              <label className="block">
                <span className={label}>Name</span>
                <input value={name} onChange={(e) => touch(setName)(e.target.value)} maxLength={120} className={field} />
                <span className={hint}>Only you see this. Kind: {KIND_LABEL[form.kind]}.</span>
              </label>
              <label className="block">
                <span className={label}>Heading</span>
                <input value={content.heading} onChange={(e) => c("heading", e.target.value)} maxLength={120} className={field} />
              </label>
              <label className="block">
                <span className={label}>Text</span>
                <textarea value={content.text} onChange={(e) => c("text", e.target.value)} maxLength={500} rows={3} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" />
              </label>
              <label className="block">
                <span className={label}>Button</span>
                <input value={content.button} onChange={(e) => c("button", e.target.value)} maxLength={40} className={field} />
              </label>
              <label className="block">
                <span className={label}>Message after signing up</span>
                <input value={content.success} onChange={(e) => c("success", e.target.value)} maxLength={300} className={field} />
              </label>
              <label className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" checked={content.askFirstName} onChange={(e) => c("askFirstName", e.target.checked)} className="accent-blue" />
                Also ask for the first name
              </label>
              <label className="flex items-center gap-2 text-[13px]">
                <input
                  type="checkbox"
                  checked={!!content.askPhone}
                  onChange={(e) => touch(setContent)({ ...content, askPhone: e.target.checked, phoneNote: content.phoneNote || PHONE_NOTE, phoneChannels: content.phoneChannels?.length ? content.phoneChannels : ["sms"] })}
                  className="accent-blue"
                />
                Also ask for a phone number
              </label>
              {content.askPhone && (
                <div className="space-y-3 border-l-2 border-line pl-4">
                  <label className="block">
                    <span className={label}>What they agree to</span>
                    <textarea value={content.phoneNote ?? ""} onChange={(e) => c("phoneNote", e.target.value)} maxLength={300} rows={2} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" />
                    <span className={hint}>Shown under the field. Giving a number counts as a yes to exactly this, so name your shop and what you send. The number is optional for the visitor.</span>
                  </label>
                  <fieldset className="flex gap-4 text-[13px]">
                    <legend className={label}>The yes covers</legend>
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
            </div>
          </Panel>

          <Panel title="Colours">
            <div className="grid grid-cols-3 gap-3">
              {([["background", "Background"], ["ink", "Text"], ["accent", "Button"]] as const).map(([k, l]) => (
                <label key={k} className="block">
                  <span className={label}>{l}</span>
                  <input type="color" value={content[k]} onChange={(e) => c(k, e.target.value)} className="h-9 w-full cursor-pointer rounded-lg border border-line bg-surface p-1" />
                </label>
              ))}
            </div>
          </Panel>

          {overlay && (
            <Panel title="When it shows">
              <div className="space-y-4">
                <label className="block">
                  <span className={label}>Show it</span>
                  <select value={trigger.when} onChange={(e) => t("when", e.target.value as FormTrigger["when"])} className={field}>
                    <option value="delay">After some seconds on the page</option>
                    <option value="scroll">After scrolling down</option>
                    <option value="exit">When the visitor is about to leave</option>
                  </select>
                </label>
                {trigger.when === "delay" && (
                  <label className="block">
                    <span className={label}>Seconds</span>
                    <input type="number" min={0} max={600} value={trigger.seconds} onChange={(e) => t("seconds", Math.max(0, Math.min(600, Math.round(Number(e.target.value) || 0))))} className={field} />
                  </label>
                )}
                {trigger.when === "scroll" && (
                  <label className="block">
                    <span className={label}>How far down the page, in percent</span>
                    <input type="number" min={1} max={100} value={trigger.percent} onChange={(e) => t("percent", Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1))))} className={field} />
                  </label>
                )}
                {trigger.when === "exit" && <p className="text-xs text-muted">On phones and tablets there is no sign of leaving, so it shows after 30 seconds there.</p>}
                <label className="block">
                  <span className={label}>Only on pages whose address contains</span>
                  <input value={trigger.pages} onChange={(e) => t("pages", e.target.value)} maxLength={200} placeholder="Every page" className={field} />
                  <span className={hint}>For example /teas. Use * for “anything”, as in /teas/*/reviews.</span>
                </label>
                <label className="block">
                  <span className={label}>After someone closes it, wait this many days</span>
                  <input type="number" min={0} max={365} value={trigger.againAfterDays} onChange={(e) => t("againAfterDays", Math.max(0, Math.min(365, Math.round(Number(e.target.value) || 0))))} className={field} />
                  <span className={hint}>Someone who signed up never sees it again in that browser.</span>
                </label>
              </div>
            </Panel>
          )}

          <Panel title="What happens to a signup">
            <div className="space-y-4">
              <label className="flex items-start gap-2 text-[13px]">
                <input type="checkbox" checked={confirm} onChange={(e) => touch(setConfirm)(e.target.checked)} className="mt-0.5 accent-blue" />
                <span>
                  <span className="font-medium">Confirm by email</span>
                  <span className="block text-xs text-muted">A new person gets one email with a button and is subscribed only after pressing it. This keeps typos, bots and other people’s addresses off your list.</span>
                  {confirm && !hasProvider && <span className="mt-1 block text-xs text-stamp">Connect a mail provider in Settings before going live, or switch this off.</span>}
                </span>
              </label>
              <label className="block">
                <span className={label}>Tags to add</span>
                <input value={tags} onChange={(e) => touch(setTags)(e.target.value)} placeholder="newsletter, popup" className={field} />
                <span className={hint}>Separate tags with commas.</span>
              </label>
            </div>
          </Panel>

          {form.kind === "embedded" && (
            <Panel title="Where it sits">
              <CopyBox label="Paste this where the form should appear" text={`<div data-inboxmill-form="${form.id}"></div>`} />
              <p className="mt-2 text-xs text-muted">The page also needs the Inboxmill script (Forms → Add to your site).</p>
            </Panel>
          )}

          {form.kind === "stock" && (
            <Panel title="Where it sits">
              <CopyBox label="Paste this into your product page" text={`<div data-inboxmill-form="${form.id}"></div>`} />
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-muted">
                <li>It shows itself only when the page says the product is sold out. WooCommerce and most Shopify themes say so by themselves; otherwise add <code>data-sold-out</code> to the tag.</li>
                <li>The page also needs the Inboxmill script (Forms → Add to your site).</li>
                <li>The email itself comes from a flow that starts with “A product is back in stock”. <a href="/flows" className="underline">Make one in Flows</a>.</li>
                <li>Works with WooCommerce and Shopify shops, which report their stock.</li>
              </ul>
            </Panel>
          )}

          <button onClick={() => setDeleting(true)} className="text-[13px] font-semibold text-stamp hover:underline">Delete this form</button>
        </div>

        <div className="lg:sticky lg:top-6 lg:self-start">
          <LivePreview form={{ id: form.id, kind: form.kind, content }} />
          <p className="mt-2 text-xs text-muted">This is the real form. Try it: nothing is sent from the preview.</p>
        </div>
      </div>

      {deleting && (
        <Dialog label="Delete form" title={`Delete ${name || "this form"}?`} onClose={() => setDeleting(false)}>
          <p className="text-[13px] text-muted">The form disappears from your site at once. People who signed up through it stay in your audience. This cannot be undone.</p>
          <div className="flex gap-2">
            <button
              disabled={pending}
              onClick={() => start(async () => (await deleteFormAction(form.id), router.push("/forms")))}
              className="inline-flex h-9 items-center rounded-lg bg-stamp px-3.5 text-[13px] font-semibold text-white disabled:opacity-50"
            >
              {pending ? "Deleting" : "Delete form"}
            </button>
            <button type="button" onClick={() => setDeleting(false)} className={quiet}>Keep it</button>
          </div>
        </Dialog>
      )}
    </>
  );
}
