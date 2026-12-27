"use client";

import Link from "next/link";
import { FilterBuilder } from "@/components/filter-builder";
import { useFormat, useT } from "@/components/i18n";
import type { Filter } from "@/lib/contacts/filter-types";
import type { StepInput } from "@/lib/flows/service";
import type { About, ChangeKind, SplitTest, WaitFor, WaitUnit } from "@/lib/flows/types";
import { field } from "../../forms/forms-client";
import { weekday, type Options, type Ready } from "./steps";

/** A question about what started the flow. Only what this start can answer is offered. */
export function AboutFields({ value, can, onChange }: { value: About; can: About["what"][]; onChange: (a: About) => void }) {
  const t = useT();
  const box = `${field} mt-1`;
  return (
    <div className="space-y-3">
      {can.length > 1 && (
        <label className="block text-[13px] font-medium">
          {t("Look at")}
          <select className={box} value={value.what} onChange={(e) => onChange(blankAbout(e.target.value as About["what"]))}>
            {can.map((w) => (
              <option key={w} value={w}>
                {w === "value" ? t("What the order or cart is worth") : t("The products in it")}
              </option>
            ))}
          </select>
        </label>
      )}
      {value.what === "value" && (
        <label className="block text-[13px] font-medium">
          {t("Worth at least, in your shop's currency")}
          <input type="number" min={0} step="0.01" className={`${box} num`} value={value.min} onChange={(e) => onChange({ what: "value", min: Math.max(0, Number(e.target.value) || 0) })} required />
          <span className="mt-1 block text-xs font-normal text-muted">{t("For a cart this is the price of its products, one of each.")}</span>
        </label>
      )}
      {value.what === "product" && (
        <label className="block text-[13px] font-medium">
          {t("A product with this in its name")}
          <input className={box} maxLength={200} value={value.text} onChange={(e) => onChange({ what: "product", text: e.target.value })} required />
        </label>
      )}
      {value.what === "property" && (
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-[13px] font-medium">
            {t("Property of the event")}
            <input className={box} maxLength={100} value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} placeholder={t("plan")} required />
          </label>
          <label className="block text-[13px] font-medium">
            {t("How to compare")}
            <select className={box} value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value as "is" | "contains" | "at_least" })}>
              <option value="is">{t("is")}</option>
              <option value="contains">{t("contains")}</option>
              <option value="at_least">{t("is at least")}</option>
            </select>
          </label>
          <label className="block text-[13px] font-medium">
            {t("Value")}
            <input className={box} maxLength={200} inputMode={value.op === "at_least" ? "decimal" : undefined} value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })} required />
          </label>
        </div>
      )}
    </div>
  );
}
export const blankAbout = (what: About["what"]): About => (what === "value" ? { what, min: 50 } : what === "product" ? { what, text: "" } : { what, name: "", op: "is", value: "" });

/** "How long" and its unit. */
function Length({ label, amount, unit, onChange }: { label: string; amount: number; unit: WaitUnit; onChange: (v: { amount: number; unit: WaitUnit }) => void }) {
  const t = useT();
  return (
    <div className="grid grid-cols-2 gap-3">
      <label className="block text-[13px] font-medium">
        {label}
        <input type="number" min={1} max={365} className={`${field} num mt-1`} value={amount} onChange={(e) => onChange({ amount: Number(e.target.value), unit })} required />
      </label>
      <label className="block text-[13px] font-medium">
        {t("Unit")}
        <select className={`${field} mt-1`} value={unit} onChange={(e) => onChange({ amount, unit: e.target.value as WaitUnit })}>
          <option value="minutes">{t("Minutes")}</option>
          <option value="hours">{t("Hours")}</option>
          <option value="days">{t("Days")}</option>
        </select>
      </label>
    </div>
  );
}

export function StepFields({ draft, onChange, fields, tags, ready, options, can }: { draft: StepInput; onChange: (s: StepInput) => void; fields: string[]; tags: string[]; ready: Ready; options: Options; /** What can be asked about the start of this flow. */ can: About["what"][] }) {
  const t = useT();
  const f = useFormat();
  const label = "block text-[13px] font-medium";
  const toSettings = (c: React.ReactNode) => (
    <Link href="/settings#webhooks" className="font-semibold text-blue hover:underline">
      {c}
    </Link>
  );
  if (draft.type === "wait") return <Length label={t("How long")} amount={draft.amount} unit={draft.unit} onChange={(v) => onChange({ ...draft, ...v })} />;
  if (draft.type === "until")
    return (
      <div className="space-y-3">
        <label className={label}>
          {t("Until they")}
          <select className={`${field} mt-1`} value={draft.event} onChange={(e) => onChange({ ...draft, event: e.target.value as WaitFor, name: undefined })}>
            <option value="order">{t("place an order")}</option>
            <option value="click">{t("click in one of your emails")}</option>
            <option value="event">{t("do something your app tells Inboxmill about")}</option>
          </select>
        </label>
        {draft.event === "event" && (
          <label className={label}>
            {t("Event name")}
            <input className={`${field} mt-1`} maxLength={100} value={draft.name ?? ""} onChange={(e) => onChange({ ...draft, name: e.target.value })} placeholder={t("Started trial")} required />
          </label>
        )}
        <Length label={t("But at most")} amount={draft.amount} unit={draft.unit} onChange={(v) => onChange({ ...draft, ...v })} />
        <p className="text-xs text-muted">{t("Counted from when the person reaches this step. They go on as soon as it happens, or when the time is over. To treat the two differently, add a split after it.")}</p>
      </div>
    );
  if (draft.type === "clock")
    return (
      <div className="space-y-3">
        <label className={label}>
          {t("Time of day")}
          <input type="time" className={`${field} num mt-1`} value={draft.at} onChange={(e) => onChange({ ...draft, at: e.target.value.slice(0, 5) })} required />
        </label>
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium">{t("On these days")}</legend>
          <div className="flex flex-wrap gap-1.5">
            {[1, 2, 3, 4, 5, 6, 7].map((d) => {
              const on = draft.days.includes(d);
              return (
                <label key={d} className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-[13px] has-focus-visible:ring-2 has-focus-visible:ring-blue/40 ${on ? "border-blue bg-blue-soft font-semibold text-blue" : "border-line text-muted hover:border-ink/30"}`}>
                  <input type="checkbox" className="sr-only" checked={on} onChange={() => onChange({ ...draft, days: on ? draft.days.filter((x) => x !== d) : [...draft.days, d].sort() })} />
                  {weekday(f, d)}
                </label>
              );
            })}
          </div>
        </fieldset>
        <p className="text-xs text-muted">{t("In the time zone of your quiet hours, which you set in Settings.")}</p>
      </div>
    );
  if (draft.type === "webhook")
    return options.addresses.length ? (
      <div className="space-y-2">
        <label className={label}>
          {t("Send to")}
          <select className={`${field} mt-1`} value={draft.endpointId} onChange={(e) => onChange({ ...draft, endpointId: e.target.value })} required>
            {options.addresses.map((a) => (
              <option key={a.id} value={a.id}>
                {a.host}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-muted">{t("The address gets the contact with fields and tags, and the order or event the flow is about. It is signed, and tried again if the address does not answer.")}</p>
      </div>
    ) : (
      <p className="text-[13px]">{t.rich("There is no webhook address yet. <a>Add one in Settings</a>, then come back.", { a: toSettings })}</p>
    );
  if (draft.type === "notify")
    return (
      <div className="space-y-3">
        <label className={label}>
          {t("Who gets the email")}
          <select className={`${field} mt-1`} value={draft.memberId} onChange={(e) => onChange({ ...draft, memberId: e.target.value })} required>
            {!options.team.some((x) => x.id === draft.memberId) && <option value="">{t("Choose someone")}</option>}
            {options.team.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          {t("What to tell them")}
          <textarea className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" rows={3} maxLength={1000} value={draft.text} onChange={(e) => onChange({ ...draft, text: e.target.value })} required />
        </label>
        <p className="text-xs text-muted">{t("Personal fields work, for example {name} or {order}. A link to the contact is added. At most 50 a day from this step.", { name: "{{first_name|there}}", order: "{{order_number}}" })}</p>
      </div>
    );
  if (draft.type === "change")
    return (
      <div className="space-y-3">
        <label className={label}>
          {t("What changes")}
          <select className={`${field} mt-1`} value={draft.what} onChange={(e) => onChange({ type: "change", id: draft.id, what: e.target.value as ChangeKind, name: e.target.value === "topic_stop" ? (options.topics[0]?.id ?? "") : "" })}>
            <option value="tag_add">{t("Put a tag on")}</option>
            <option value="tag_remove">{t("Take a tag off")}</option>
            <option value="field">{t("Set a field")}</option>
            {(options.topics.length > 0 || draft.what === "topic_stop") && <option value="topic_stop">{t("Stop a topic")}</option>}
          </select>
        </label>
        {draft.what === "topic_stop" ? (
          <label className={label}>
            {t("Topic")}
            <select className={`${field} mt-1`} value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} required>
              {!options.topics.some((x) => x.id === draft.name) && <option value="">{t("Choose a topic")}</option>}
              {options.topics.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs font-normal text-muted">{t("They no longer get campaigns about it. Only they can turn it on again.")}</span>
          </label>
        ) : (
          <label className={label}>
            {draft.what === "field" ? t("Field") : t("Tag")}
            <input className={`${field} mt-1`} list="step-names" maxLength={100} value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} required />
            <datalist id="step-names">
              {(draft.what === "field" ? fields : tags).map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          </label>
        )}
        {draft.what === "field" && (
          <label className={label}>
            {t("Value")}
            <input className={`${field} mt-1`} maxLength={1000} value={draft.value ?? ""} onChange={(e) => onChange({ ...draft, value: e.target.value })} />
            <span className="mt-1 block text-xs font-normal text-muted">{t("Leave it empty to empty the field. Personal fields work, for example {order}.", { order: "{{order_number}}" })}</span>
          </label>
        )}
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
          {t("Personal fields work, for example {name}, {product} with {url} for what the flow is about, {order} with {tracking} for their order, and {review} for the page to review it. Messages wait between 21:00 and 08:00.", {
            name: "{{first_name|there}}",
            product: "{{product}}",
            url: "{{product_url}}",
            order: "{{order_number}}",
            tracking: "{{tracking_url}}",
            review: "{{review_url}}",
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
  const about = draft.type === "split" ? draft.about : undefined;
  return (
    <div className="space-y-2">
      {draft.type === "split" && (
        <fieldset className="mb-3 space-y-2 text-[13px]">
          <legend className="mb-1 font-medium">{t("Who takes the yes branch")}</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="split" checked={!byChance && !about} onChange={() => onChange({ ...draft, percent: undefined, test: undefined, about: undefined })} className="accent-blue" />
            {t("People who match a condition")}
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="split" checked={byChance} onChange={() => onChange({ ...draft, percent: 50, about: undefined })} className="accent-blue" />
            {t("A random share of people")}
          </label>
          {(can.length > 0 || about) && (
            <label className="flex items-center gap-2">
              <input type="radio" name="split" checked={!!about} onChange={() => onChange({ ...draft, percent: undefined, test: undefined, about: blankAbout(can[0]) })} className="accent-blue" />
              {t("By what started the flow")}
            </label>
          )}
        </fieldset>
      )}
      {draft.type === "split" && byChance ? (
        <div className="space-y-3">
          <label className="block text-[13px] font-medium">
            {t("Percent in the yes branch")}
            <input type="number" min={1} max={99} className={`${field} num mt-1`} value={draft.percent} onChange={(e) => onChange({ ...draft, percent: Math.min(99, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} required />
          </label>
          <label className="flex items-start gap-2 text-[13px] font-medium">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-blue" checked={!!draft.test} onChange={(e) => onChange({ ...draft, test: e.target.checked ? { metric: "clicks", people: 200 } : undefined })} />
            <span>
              {t("Pick the better branch by itself")}
              <span className="block text-xs font-normal text-muted">{t("Without it, the split stays as it is and you compare the numbers.")}</span>
            </span>
          </label>
          {draft.test && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={label}>
                {t("Better means more people who")}
                <select className={`${field} mt-1`} value={draft.test.metric} onChange={(e) => onChange({ ...draft, test: { ...draft.test!, metric: e.target.value as SplitTest["metric"] } })}>
                  <option value="clicks">{t("click in an email of the branch")}</option>
                  <option value="opens">{t("open an email of the branch")}</option>
                  <option value="orders">{t("order afterwards")}</option>
                </select>
              </label>
              <label className={label}>
                {t("People in each branch first")}
                <input type="number" min={20} max={100000} className={`${field} num mt-1`} value={draft.test.people} onChange={(e) => onChange({ ...draft, test: { ...draft.test!, people: Math.round(Number(e.target.value)) } })} required />
              </label>
              <p className="text-xs text-muted sm:col-span-2">{t("People count three days after the split. The better branch is picked once the difference is too large to be luck, or after four times as many people. From then on everyone new takes it.")}</p>
            </div>
          )}
        </div>
      ) : about ? (
        <AboutFields value={about} can={can.length ? can : [about.what]} onChange={(a) => draft.type === "split" && onChange({ ...draft, about: a })} />
      ) : (
        <FilterBuilder value={draft.filter as Filter} onChange={(x) => onChange({ ...draft, filter: x })} fields={fields} />
      )}
      {!byChance && !about && <p className="text-xs text-muted">
        {draft.type === "check"
          ? t("Looked at when the person reaches this step. People who match go on; the others leave the flow.")
          : t("Looked at when the person reaches this step. People who match take the yes branch; the others take the no branch. Add the branches' steps on the canvas.")}
      </p>}
    </div>
  );
}

