"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, Plus } from "lucide-react";
import { needsShop, type Trigger } from "@/lib/flows/types";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { newFlowAction, readyFlowAction } from "./actions";
import { useT } from "@/components/i18n";
import { m, type T } from "@/lib/i18n/translate";

const KINDS: { type: Trigger["type"]; label: string; hint: string }[] = [
  { type: "subscribed", label: m("Someone subscribes"), hint: m("Starts when a person becomes subscribed: through a form, by hand or by an agent. Not for people you import.") },
  { type: "tag_added", label: m("Someone gets a tag"), hint: m("Starts when the tag is put on a subscribed person.") },
  { type: "order_placed", label: m("Someone places an order"), hint: m("Starts when your connected shop reports a paid order from a subscribed contact.") },
  { type: "order_shipped", label: m("An order is on its way"), hint: m("Starts when your connected shop says the order was sent. WooCommerce says so when an order is completed.") },
  { type: "order_delivered", label: m("An order is delivered"), hint: m("Starts when your connected shop says the order arrived. Not every shop knows.") },
  { type: "order_refunded", label: m("Money for an order is given back"), hint: m("Starts when all or a part of the money goes back to the customer.") },
  { type: "order_cancelled", label: m("An order is cancelled"), hint: m("Starts when a paid order, or one that waits for payment, is cancelled in your shop.") },
  { type: "replenish", label: m("Something they bought runs out"), hint: m("Inboxmill learns from your orders how long a product lasts. It needs at least three people who bought the same product again. Checked once a night.") },
  { type: "no_order", label: m("Someone has not ordered for a while"), hint: m("Checked once a night. Starts for subscribed contacts whose last paid order is that old.") },
  { type: "cart_abandoned", label: m("Someone leaves items in their cart"), hint: m("Needs the site script on your shop. Checked every 15 minutes; an order after the cart stops it.") },
  { type: "browse_abandoned", label: m("Someone looks at a product and does not buy"), hint: m("Needs the site script. Not for people who put something in the cart or ordered since. At most once a day.") },
  { type: "date", label: m("A date comes round each year"), hint: m("A birthday or any date in a contact field (YYYY-MM-DD or MM-DD), or the day they signed up. The day goes by the time zone of your quiet hours, which you set in Settings.") },
  { type: "event", label: m("A custom event happens"), hint: m("An event your own app sends to the API, for example “Started trial”.") },
  { type: "back_in_stock", label: m("A product is back in stock"), hint: m("For people who asked through a “Back in stock” form on your product page. Works with WooCommerce and Shopify. Checked every 15 minutes.") },
  { type: "price_drop", label: m("A product gets cheaper"), hint: m("For people who looked at it in the 30 days before, or have it on their wish list, and have not bought it. Needs the site script. At most once in three days for each person.") },
  { type: "wishlist", label: m("Something waits on a wish list"), hint: m("For people who put a product on their wish list and have not bought it. Needs the wish list button from Settings, under Customer page. Checked every 15 minutes.") },
  { type: "wishlist_low", label: m("Something on a wish list is almost sold out"), hint: m("Works with shops that say how many are left: WooCommerce when it counts stock, Shopify and Payload. Once for each product, and at most once in three days for each person.") },
];
const REPEATS: Partial<Record<Trigger["type"], string>> = {
  cart_abandoned: m("A person can come back in for each new cart, but is never in the flow twice at once."),
  browse_abandoned: m("A person can come back in for each day of browsing, but is never in the flow twice at once."),
  date: m("A person can come back in for each year, but is never in the flow twice at once."),
  event: m("A person can come back in for each time the event happens, but is never in the flow twice at once."),
  back_in_stock: m("A person can come back in for each product they ask about, but is never in the flow twice at once."),
  price_drop: m("A person can come back in for another price drop, but is never in the flow twice at once."),
  wishlist: m("A person can come back in for something they add later, but is never in the flow twice at once."),
  wishlist_low: m("A person can come back in for another product, but is never in the flow twice at once."),
  replenish: m("A person can come back in for each purchase, but is never in the flow twice at once."),
};
const EACH_ORDER = m("A person goes through it once for each order, even when two orders overlap.");
const ORDER_NEWS: Trigger["type"][] = ["order_shipped", "order_delivered", "order_refunded", "order_cancelled"];
/** How often a person may go through a flow with this start. */
export const onceOrAgain = (t: T, tr: Trigger) => t(ORDER_NEWS.includes(tr.type) || (tr.type === "order_placed" && tr.every) ? EACH_ORDER : REPEATS[tr.type] ?? m("A person goes through this flow once."));

/** The choice of what starts a flow. Used when making a flow and when changing its start. */
/** Without `shop`, triggers that need one are left out, unless the flow already starts with one. */
export function TriggerFields({ value, onChange, tags, fields = [], shop = true }: { value: Trigger; onChange: (t: Trigger) => void; tags: string[]; fields?: string[]; shop?: boolean }) {
  const t = useT();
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
                  : type === "replenish"
                    ? { type, daysBefore: 3 }
                    : type === "wishlist"
                      ? { type, days: 3 }
                      : type === "wishlist_low"
                        ? { type, left: 3 }
                : ({ type } as Trigger),
    );
  return (
    <div className="space-y-3">
      <label className="block text-[13px] font-medium">
        {t("Starts when")}
        <select className={`${field} mt-1`} value={value.type} onChange={(e) => pick(e.target.value)}>
          {KINDS.filter((k) => shop || !needsShop(k) || k.type === value.type).map((k) => (
            <option key={k.type} value={k.type}>
              {t(k.label)}
            </option>
          ))}
        </select>
      </label>
      {value.type === "tag_added" && (
        <label className="block text-[13px] font-medium">
          {t("Tag")}
          <input className={`${field} mt-1`} list="flow-tags" value={value.tag} onChange={(e) => onChange({ type: "tag_added", tag: e.target.value })} placeholder={t("vip")} required />
          <datalist id="flow-tags">
            {tags.map((tag) => (
              <option key={tag} value={tag} />
            ))}
          </datalist>
        </label>
      )}
      {value.type === "order_placed" && (
        <label className="flex items-center gap-2 text-[13px] font-medium">
          <input type="checkbox" checked={!!value.every} onChange={(e) => onChange(e.target.checked ? { type: "order_placed", every: true } : { type: "order_placed" })} className="h-4 w-4 accent-blue" />
          {t("For every order, not only once for each person")}
        </label>
      )}
      {value.type === "replenish" && (
        <label className="block text-[13px] font-medium">
          {t("Days before it runs out")}
          <input type="number" min={0} max={60} className={`${field} num mt-1`} value={value.daysBefore} onChange={(e) => onChange({ type: "replenish", daysBefore: Number(e.target.value) })} required />
        </label>
      )}
      {value.type === "no_order" && (
        <label className="block text-[13px] font-medium">
          {t("Days without an order")}
          <input type="number" min={1} max={3650} className={`${field} num mt-1`} value={value.days} onChange={(e) => onChange({ type: "no_order", days: Number(e.target.value) })} required />
        </label>
      )}
      {(value.type === "cart_abandoned" || value.type === "browse_abandoned") && (
        <label className="block text-[13px] font-medium">
          {t("Hours to wait for an order")}
          <input type="number" min={1} max={72} className={`${field} num mt-1`} value={value.hours} onChange={(e) => onChange({ type: value.type, hours: Number(e.target.value) })} required />
        </label>
      )}
      {value.type === "date" && (
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-[13px] font-medium">
            {t("The date")}
            <select className={`${field} mt-1`} value={value.field} onChange={(e) => onChange({ ...value, field: e.target.value })}>
              <option value="created_at">{t("The day they signed up")}</option>
              {fields.map((f) => (
                <option key={f} value={f}>
                  {t("Field: {name}", { name: f })}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-[13px] font-medium">
            {t("Days before")}
            <input type="number" min={0} max={30} className={`${field} num mt-1`} value={value.daysBefore} onChange={(e) => onChange({ ...value, daysBefore: Number(e.target.value) })} required />
          </label>
        </div>
      )}
      {value.type === "event" && (
        <label className="block text-[13px] font-medium">
          {t("Event name")}
          <input className={`${field} mt-1`} maxLength={100} value={value.name} onChange={(e) => onChange({ type: "event", name: e.target.value })} placeholder={t("Started trial")} required />
        </label>
      )}
      {value.type === "price_drop" && (
        <label className="block text-[13px] font-medium">
          {t("At least this much cheaper, in percent")}
          <input type="number" min={1} max={90} className={`${field} num mt-1`} value={value.percent} onChange={(e) => onChange({ type: "price_drop", percent: Number(e.target.value) })} required />
        </label>
      )}
      {value.type === "wishlist" && (
        <label className="block text-[13px] font-medium">
          {t("Days on the list without an order")}
          <input type="number" min={1} max={90} className={`${field} num mt-1`} value={value.days} onChange={(e) => onChange({ type: "wishlist", days: Number(e.target.value) })} required />
        </label>
      )}
      {value.type === "wishlist_low" && (
        <label className="block text-[13px] font-medium">
          {t("This many left, or fewer")}
          <input type="number" min={1} max={1000} className={`${field} num mt-1`} value={value.left} onChange={(e) => onChange({ type: "wishlist_low", left: Number(e.target.value) })} required />
        </label>
      )}
      <p className="text-xs text-muted">
        {t(KINDS.find((k) => k.type === value.type)!.hint)} {onceOrAgain(t, value)}
      </p>
    </div>
  );
}

export function NewFlowButton({ tags, fields = [], shop }: { tags: string[]; fields?: string[]; shop: boolean }) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState<Trigger>({ type: "subscribed" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <button type="button" className={primary} onClick={() => setOpen(true)}>
        <Plus size={15} /> {t("New flow")}
      </button>
      {open && (
        <Dialog label={t("New flow")} title={t("New flow")} onClose={() => setOpen(false)}>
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
              {t("Name")}
              <input className={`${field} mt-1`} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Welcome")} autoFocus required />
            </label>
            <TriggerFields value={trigger} onChange={setTrigger} tags={tags} fields={fields} shop={shop} />
            {error && (
              <p role="alert" className="text-[13px] text-stamp">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className={quiet} onClick={() => setOpen(false)}>
                {t("Cancel")}
              </button>
              <button type="submit" className={primary} disabled={pending}>
                {pending ? t("Creating") : t("Create flow")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

export type ReadyItem = { id: string; name: string; about: string; needs?: string; emails: number; made: boolean };

/** Flows with their emails already written. Picking one makes a draft and opens it. */
/** Without `shop` the list says that more come with one. */
export function ReadyFlowsButton({ items, shop }: { items: ReadyItem[]; shop: boolean }) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <button type="button" className={quiet} onClick={() => setOpen(true)}>
        <BookOpen size={15} /> {t("Ready-made flows")}
      </button>
      {open && (
        <Dialog label={t("Ready-made flows")} title={t("Ready-made flows")} onClose={() => setOpen(false)} wide>
          <p className="mb-3 text-[13px] text-muted">{t("The emails are already written, in your subscribers' language. You get a draft: read it, change what you like, then turn it on.")}</p>
          {!shop && <p className="mb-3 text-[13px] text-muted">{t("Flows for orders, carts and wish lists show up here once you connect a shop in Settings.")}</p>}
          {error && (
            <p role="alert" className="mb-3 text-[13px] text-stamp">
              {error}
            </p>
          )}
          <ul className="max-h-[60vh] divide-y divide-line overflow-y-auto pr-1">
            {items.map((x) => (
              <li key={x.id} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="text-[13.5px] font-semibold">
                    {x.name} <span className="ml-1 text-xs font-normal text-muted">{t("{n, plural, one {# email} other {# emails}}", { n: x.emails })}</span>
                  </p>
                  <p className="text-[13px] text-muted">{x.about}</p>
                  {x.needs && <p className="mt-0.5 text-xs text-muted">{x.needs}</p>}
                  {x.made && <p className="mt-0.5 text-xs font-medium text-leaf">{t("You already have a flow with this start.")}</p>}
                </div>
                <button
                  type="button"
                  className={quiet}
                  disabled={pending}
                  aria-label={t("Use “{name}”", { name: x.name })}
                  onClick={() => {
                    setMaking(x.id);
                    start(async () => {
                      const r = await readyFlowAction(x.id);
                      if ("error" in r) return setError(r.error);
                      router.push(`/flows/${r.id}`);
                    });
                  }}
                >
                  {pending && making === x.id ? t("Creating") : t("Use")}
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  );
}
