"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import type { Trigger } from "@/lib/flows/types";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { newFlowAction } from "./actions";

const KINDS: { type: Trigger["type"]; label: string; hint: string }[] = [
  { type: "subscribed", label: "Someone subscribes", hint: "Starts when a person becomes subscribed: through a form, by hand or by an agent. Not for people you import." },
  { type: "tag_added", label: "Someone gets a tag", hint: "Starts when the tag is put on a subscribed person." },
  { type: "order_placed", label: "Someone places an order", hint: "Starts when your connected shop reports a paid order from a subscribed contact." },
  { type: "no_order", label: "Someone has not ordered for a while", hint: "Checked once a night. Starts for subscribed contacts whose last paid order is that old." },
  { type: "cart_abandoned", label: "Someone leaves items in their cart", hint: "Needs the site script on your shop. Checked every 15 minutes; an order after the cart stops it." },
  { type: "browse_abandoned", label: "Someone looks at a product and does not buy", hint: "Needs the site script. Not for people who put something in the cart or ordered since. At most once a day." },
  { type: "date", label: "A date comes round each year", hint: "A birthday or any date in a contact field (YYYY-MM-DD or MM-DD), or the day they signed up. Checked through the day, in UTC." },
  { type: "event", label: "A custom event happens", hint: "An event your own app sends to the API, for example “Started trial”." },
  { type: "back_in_stock", label: "A product is back in stock", hint: "For people who asked through a “Back in stock” form on your product page. Works with WooCommerce and Shopify. Checked every 15 minutes." },
  { type: "price_drop", label: "A product gets cheaper", hint: "For people who looked at it in the 30 days before and have not bought it. Needs the site script. At most once in three days for each person." },
];
const REPEATS: Partial<Record<Trigger["type"], string>> = { cart_abandoned: "each new cart", browse_abandoned: "each day of browsing", date: "each year", event: "each time the event happens", back_in_stock: "each product they ask about", price_drop: "another price drop" };
/** How often a person may go through a flow with this start. */
export const onceOrAgain = (t: Trigger["type"]) => (REPEATS[t] ? `A person can come back in for ${REPEATS[t]}, but is never in the flow twice at once.` : "A person goes through this flow once.");

/** The choice of what starts a flow. Used when making a flow and when changing its start. */
export function TriggerFields({ value, onChange, tags, fields = [] }: { value: Trigger; onChange: (t: Trigger) => void; tags: string[]; fields?: string[] }) {
  const pick = (type: string): void =>
    onChange(
      type === "tag_added"
        ? { type, tag: tags[0] ?? "" }
        : type === "no_order"
          ? { type, days: 90 }
          : type === "cart_abandoned" || type === "browse_abandoned"
            ? { type, hours: type === "cart_abandoned" ? 2 : 4 }
            : type === "date"
              ? { type, field: fields.includes("birthday") ? "birthday" : "created_at", daysBefore: 0 }
              : type === "event"
                ? { type, name: "" }
                : type === "price_drop"
                  ? { type, percent: 10 }
                : ({ type } as Trigger),
    );
  return (
    <div className="space-y-3">
      <label className="block text-[13px] font-medium">
        Starts when
        <select className={`${field} mt-1`} value={value.type} onChange={(e) => pick(e.target.value)}>
          {KINDS.map((k) => (
            <option key={k.type} value={k.type}>
              {k.label}
            </option>
          ))}
        </select>
      </label>
      {value.type === "tag_added" && (
        <label className="block text-[13px] font-medium">
          Tag
          <input className={`${field} mt-1`} list="flow-tags" value={value.tag} onChange={(e) => onChange({ type: "tag_added", tag: e.target.value })} placeholder="vip" required />
          <datalist id="flow-tags">
            {tags.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </label>
      )}
      {value.type === "no_order" && (
        <label className="block text-[13px] font-medium">
          Days without an order
          <input type="number" min={1} max={3650} className={`${field} num mt-1`} value={value.days} onChange={(e) => onChange({ type: "no_order", days: Number(e.target.value) })} required />
        </label>
      )}
      {(value.type === "cart_abandoned" || value.type === "browse_abandoned") && (
        <label className="block text-[13px] font-medium">
          Hours to wait for an order
          <input type="number" min={1} max={72} className={`${field} num mt-1`} value={value.hours} onChange={(e) => onChange({ type: value.type, hours: Number(e.target.value) })} required />
        </label>
      )}
      {value.type === "date" && (
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-[13px] font-medium">
            The date
            <select className={`${field} mt-1`} value={value.field} onChange={(e) => onChange({ ...value, field: e.target.value })}>
              <option value="created_at">The day they signed up</option>
              {fields.map((f) => (
                <option key={f} value={f}>
                  Field: {f}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-[13px] font-medium">
            Days before
            <input type="number" min={0} max={30} className={`${field} num mt-1`} value={value.daysBefore} onChange={(e) => onChange({ ...value, daysBefore: Number(e.target.value) })} required />
          </label>
        </div>
      )}
      {value.type === "event" && (
        <label className="block text-[13px] font-medium">
          Event name
          <input className={`${field} mt-1`} maxLength={100} value={value.name} onChange={(e) => onChange({ type: "event", name: e.target.value })} placeholder="Started trial" required />
        </label>
      )}
      {value.type === "price_drop" && (
        <label className="block text-[13px] font-medium">
          At least this much cheaper, in percent
          <input type="number" min={1} max={90} className={`${field} num mt-1`} value={value.percent} onChange={(e) => onChange({ type: "price_drop", percent: Number(e.target.value) })} required />
        </label>
      )}
      <p className="text-xs text-muted">
        {KINDS.find((k) => k.type === value.type)!.hint} {onceOrAgain(value.type)}
      </p>
    </div>
  );
}

export function NewFlowButton({ tags, fields = [] }: { tags: string[]; fields?: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState<Trigger>({ type: "subscribed" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <button type="button" className={primary} onClick={() => setOpen(true)}>
        <Plus size={15} /> New flow
      </button>
      {open && (
        <Dialog label="New flow" title="New flow" onClose={() => setOpen(false)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await newFlowAction({ name, trigger });
                if ("error" in r) return setError(r.error);
                router.push(`/flows/${r.id}`);
              });
            }}
          >
            <label className="block text-[13px] font-medium">
              Name
              <input className={`${field} mt-1`} value={name} onChange={(e) => setName(e.target.value)} placeholder="Welcome" autoFocus required />
            </label>
            <TriggerFields value={trigger} onChange={setTrigger} tags={tags} fields={fields} />
            {error && (
              <p role="alert" className="text-[13px] text-stamp">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className={quiet} onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="submit" className={primary} disabled={pending}>
                {pending ? "Creating" : "Create flow"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
