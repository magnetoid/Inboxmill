"use client";

import { useId } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { countryName, SHOP_CONDITIONS, type Condition, type Where } from "@/lib/contacts/filter-types";
import type { FilterOptions } from "@/lib/contacts/filter-refs";
import { isShortLived, KEPT_DAYS, NUMBERS, PROPERTY_LABEL, SHOP_THINGS, THING_KEYS, THINGS, type PropertyOp, type Thing } from "@/lib/contacts/things";
import { CUSTOMER_GROUPS, GROUP_LABEL } from "@/lib/predictions/groups";
import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";

const FIELD_OPS = [
  ["equals", m("is")],
  ["not_equals", m("is not")],
  ["contains", m("contains")],
  ["is_set", m("is filled in")],
  ["is_not_set", m("is empty")],
] as const;

export const input = "h-8 rounded-md border border-line bg-surface px-2 text-[13px]";

export const NO_OPTIONS: FilterOptions = { tags: [], fields: [], categories: [], events: [], forms: [], segments: [], countries: [], cities: [], products: [], shop: false };

type Kind = [Condition["type"], string, () => Condition];
const KINDS: Kind[] = [
  ["field", m("Field"), () => ({ type: "field", field: "email", op: "contains", value: "" })],
  ["tag", m("Tag"), () => ({ type: "tag", op: "has", tag: "" })],
  ["orders", m("Orders"), () => ({ type: "orders", op: "at_least", count: 1 })],
  ["spent", m("Money spent"), () => ({ type: "spent", op: "at_least", amount: 100 })],
  ["bought", m("Bought a product"), () => ({ type: "bought", op: "has", product: "" })],
  ["visited", m("Visited the site"), () => ({ type: "visited", op: "has", days: 30 })],
  ["viewed_product", m("Viewed a product"), () => ({ type: "viewed_product", op: "has", text: "", days: 30 })],
  ["email", m("Email activity"), () => ({ type: "email", op: "opened", days: 30 })],
  ["added", m("Added"), () => ({ type: "added", op: "within", days: 30 })],
  ["quiet", m("Stopped reading"), () => ({ type: "quiet", op: "is" })],
  ["churn_risk", m("Risk of losing them"), () => ({ type: "churn_risk", risk: "high" })],
  ["customer_group", m("Customer group"), () => ({ type: "customer_group", group: "champions" })],
  ["next_order", m("Next order expected"), () => ({ type: "next_order", days: 14 })],
  ["expected_spend", m("Expected spend"), () => ({ type: "expected_spend", min: 100 })],
  ["did", m("Did something"), () => ({ type: "did", what: "order", op: "at_least", count: 1, days: 30 })],
  ["place", m("Country or city"), () => ({ type: "place", part: "country", op: "is", value: "" })],
  ["consent", m("Agreed to a channel"), () => ({ type: "consent", channel: "email", op: "has" })],
  ["signup_form", m("Signed up through a form"), () => ({ type: "signup_form", op: "has" })],
  ["category", m("Bought from a category"), () => ({ type: "category", op: "has", category: "" })],
  ["average_order", m("Average order"), () => ({ type: "average_order", op: "at_least", amount: 50 })],
  ["segment", m("In another saved filter"), () => ({ type: "segment", op: "in", segment: "", name: "" })],
  ["engagement", m("Engagement score"), () => ({ type: "engagement", op: "at_least", score: 50 })],
  ["moved_group", m("Moved to a customer group"), () => ({ type: "moved_group", to: "at_risk", days: 30 })],
];
/** How the list of conditions is laid out. */
const SHELVES: [string, Condition["type"][]][] = [
  [m("The person"), ["field", "tag", "added", "consent", "signup_form", "segment"]],
  [m("Orders"), ["orders", "spent", "average_order", "bought", "category", "place"]],
  [m("What they did"), ["did", "visited", "viewed_product", "email", "quiet", "engagement"]],
  [m("Worked out each night"), ["customer_group", "moved_group", "churn_risk", "next_order", "expected_spend"]],
];
const whole = (v: string, min: number) => Math.max(min, Math.round(Number(v) || 0));

/** "ever" or "in the last N days". */
function Days({ days, onChange, optional }: { days?: number; onChange: (d?: number) => void; optional?: boolean }) {
  const t = useT();
  return (
    <>
      {optional ? (
        <select aria-label={t("When")} className={input} value={days ? "last" : "ever"} onChange={(e) => onChange(e.target.value === "last" ? 30 : undefined)}>
          <option value="ever">{t("ever")}</option>
          <option value="last">{t("in the last")}</option>
        </select>
      ) : (
        <span className="text-[13px] text-muted">{t("in the last")}</span>
      )}
      {days !== undefined && (
        <>
          <input aria-label={t("Days")} type="number" min={1} max={3650} className={`${input} w-20`} value={days} onChange={(e) => onChange(whole(e.target.value, 1))} />
          <span className="text-[13px] text-muted">{t("days")}</span>
        </>
      )}
    </>
  );
}

const OP_LABEL: Record<PropertyOp, string> = { is: m("is"), is_not: m("is not"), contains: m("contains"), at_least: m("is at least"), at_most: m("is at most") };
const opsOf = (property: string, what: Thing): PropertyOp[] => (what === "custom" ? ["is", "is_not", "contains", "at_least", "at_most"] : NUMBERS.includes(property) ? ["at_least", "at_most", "is"] : ["is", "is_not", "contains"]);

/** "Did something": how many times, how lately, and with which details. */
function Did({ c, onChange, options }: { c: Extract<Condition, { type: "did" }>; onChange: (c: Condition) => void; options: FilterOptions }) {
  const t = useT();
  const id = useId();
  const where = c.where ?? [];
  const own = options.events.find((e) => e.name.toLowerCase() === (c.name ?? "").toLowerCase());
  const properties: readonly string[] = THINGS[c.what].properties ?? own?.properties ?? [];
  const put = (next: Where[]) => {
    const { where: _, ...plain } = c;
    onChange(next.length ? { ...plain, where: next } : plain);
  };
  const change = (i: number, w: Partial<Where>) => put(where.map((x, j) => (j === i ? { ...x, ...w } : x)));
  return (
    <>
      <select
        aria-label={t("What they did")}
        className={`${input} max-w-44`}
        value={c.what}
        onChange={(e) => {
          const what = e.target.value as Thing;
          onChange({ type: "did", what, ...(what === "custom" ? { name: options.events[0]?.name ?? "" } : {}), op: c.op, count: c.count, ...(c.days ? { days: c.days } : {}) });
        }}
      >
        {THING_KEYS.filter((k) => options.shop || !SHOP_THINGS.includes(k) || k === c.what).map((k) => (
          <option key={k} value={k}>
            {t(THINGS[k].pick)}
          </option>
        ))}
      </select>
      {c.what === "custom" && (
        <>
          <input aria-label={t("Name of your event")} list={`${id}-events`} className={`${input} w-40`} value={c.name ?? ""} placeholder={t("Booked a table")} onChange={(e) => onChange({ ...c, name: e.target.value })} />
          <datalist id={`${id}-events`}>
            {options.events.map((e) => (
              <option key={e.name} value={e.name} />
            ))}
          </datalist>
        </>
      )}
      <select aria-label={t("Rule")} className={input} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as typeof c.op, count: e.target.value === "at_least" ? Math.max(1, c.count) : c.count })}>
        <option value="at_least">{t("at least")}</option>
        <option value="at_most">{t("at most")}</option>
        <option value="exactly">{t("exactly")}</option>
      </select>
      <input aria-label={t("How many times")} type="number" min={c.op === "at_least" ? 1 : 0} className={`${input} w-16`} value={c.count} onChange={(e) => onChange({ ...c, count: whole(e.target.value, c.op === "at_least" ? 1 : 0) })} />
      <span className="text-[13px] text-muted">{t("{n, plural, one {time} other {times}}", { n: c.count })}</span>
      <Days
        optional
        days={c.days}
        onChange={(days) => {
          const { days: _, ...plain } = c;
          onChange(days ? { ...plain, days } : plain);
        }}
      />
      {where.map((w, i) => (
        <span key={i} className="order-1 flex basis-full flex-wrap items-center gap-1.5 pl-4">
          <span className="text-[13px] text-muted">{i ? t("and") : t("where")}</span>
          {c.what === "custom" ? (
            <>
              <input aria-label={t("Detail")} list={`${id}-props`} className={`${input} w-32`} value={w.property} onChange={(e) => change(i, { property: e.target.value })} />
              <datalist id={`${id}-props`}>
                {properties.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </>
          ) : (
            <select aria-label={t("Detail")} className={input} value={w.property} onChange={(e) => change(i, { property: e.target.value, op: opsOf(e.target.value, c.what)[0], value: "" })}>
              {properties.map((p) => (
                <option key={p} value={p}>
                  {t(PROPERTY_LABEL[p])}
                </option>
              ))}
            </select>
          )}
          <select aria-label={t("Detail rule")} className={input} value={w.op} onChange={(e) => change(i, { op: e.target.value as PropertyOp })}>
            {opsOf(w.property, c.what).map((o) => (
              <option key={o} value={o}>
                {t(OP_LABEL[o])}
              </option>
            ))}
          </select>
          {w.property === "country" && c.what === "order" ? (
            <Country label={t("Detail value")} value={w.value} options={options} onChange={(value) => change(i, { value })} />
          ) : (
            <input aria-label={t("Detail value")} inputMode={w.op === "at_least" || w.op === "at_most" ? "decimal" : undefined} className={`${input} w-36`} value={w.value} onChange={(e) => change(i, { value: w.op === "at_least" || w.op === "at_most" ? e.target.value.replace(",", ".") : e.target.value })} />
          )}
          <button type="button" aria-label={t("Remove detail")} onClick={() => put(where.filter((_, j) => j !== i))} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-mist hover:text-stamp">
            <X size={15} />
          </button>
        </span>
      ))}
      <span className="order-1 flex basis-full flex-wrap items-center gap-x-3 pl-4 text-xs text-muted">
        {where.length < 3 && (
          <button type="button" onClick={() => put([...where, { property: properties[0] ?? "", op: opsOf(properties[0] ?? "", c.what)[0], value: "" }])} className="inline-flex items-center gap-1 font-semibold text-blue hover:underline">
            <Plus size={13} /> {t("Add detail")}
          </button>
        )}
        {isShortLived(c.what) && (!c.days || c.days > KEPT_DAYS) && <span>{t("Only the last {days} days are kept.", { days: KEPT_DAYS })}</span>}
      </span>
    </>
  );
}

/** Countries orders went to. Two letters are typed only when the shop has not sent any yet. */
function Country({ label, value, options, onChange }: { label: string; value: string; options: FilterOptions; onChange: (v: string) => void }) {
  const t = useT();
  if (!options.countries.length) return <input aria-label={label} className={`${input} w-20 uppercase`} maxLength={2} value={value} placeholder={t("RS")} onChange={(e) => onChange(e.target.value)} />;
  const codes = value && !options.countries.includes(value.toUpperCase()) ? [...options.countries, value.toUpperCase()] : options.countries;
  const named = codes.map((c) => [c, countryName(c, t.locale)]).sort((a, b) => a[1].localeCompare(b[1], t.locale));
  return (
    <select aria-label={label} className={`${input} max-w-48`} value={value.toUpperCase()} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("Choose a country")}</option>
      {named.map(([c, n]) => (
        <option key={c} value={c}>
          {n}
        </option>
      ))}
    </select>
  );
}

export function ConditionRow({ c, onChange, onRemove, fields, options }: { c: Condition; onChange: (c: Condition) => void; onRemove: () => void; fields: string[]; options: FilterOptions }) {
  const t = useT();
  const id = useId();
  const products = options.products;
  const pick = <T extends string>(label: string, value: T, options: [T, string][], set: (v: T) => void) => (
    <select aria-label={label} className={input} value={value} onChange={(e) => set(e.target.value as T)}>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select aria-label={t("Condition type")} className={`${input} max-w-48`} value={c.type} onChange={(e) => {
        const next = KINDS.find((k) => k[0] === e.target.value)![2]();
        onChange(next.type === "did" && !options.shop ? { ...next, what: "email_open" } : next);
      }}>
        {SHELVES.map(([shelf, all]) => [shelf, all.filter((v) => options.shop || !SHOP_CONDITIONS.includes(v) || v === c.type)] as const).filter(([, types]) => types.length).map(([shelf, types]) => (
          <optgroup key={shelf} label={t(shelf)}>
            {types.map((v) => (
              <option key={v} value={v}>
                {t(KINDS.find((k) => k[0] === v)![1])}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {c.type === "did" && <Did c={c} onChange={onChange} options={options} />}
      {c.type === "place" && (
        <>
          {pick(t("Country or city"), c.part, [["country", t("country")], ["city", t("city")]], (part) => onChange({ type: "place", part, op: c.op, value: "" }))}
          {pick(t("Rule"), c.op, [["is", t("is")], ["is_not", t("is not")]], (op) => onChange({ ...c, op }))}
          {c.part === "country" ? (
            <Country label={t("Place")} value={c.value} options={options} onChange={(value) => onChange({ ...c, value })} />
          ) : (
            <>
              <input aria-label={t("Place")} list={`${id}-cities`} className={`${input} w-40`} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} />
              <datalist id={`${id}-cities`}>
                {options.cities.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
            </>
          )}
          <span className="text-[13px] text-muted">{t("on their latest order")}</span>
        </>
      )}
      {c.type === "consent" && (
        <>
          {pick(t("Rule"), c.op, [["has", t("agreed to")], ["has_not", t("did not agree to")]], (op) => onChange({ ...c, op }))}
          {pick(t("Channel"), c.channel, [["email", t("Email")], ["sms", "SMS"], ["whatsapp", "WhatsApp"], ["push", t("Notifications")]], (channel) => onChange({ ...c, channel }))}
        </>
      )}
      {c.type === "signup_form" && (
        <>
          {pick(t("Rule"), c.op, [["has", t("yes")], ["has_not", t("no")]], (op) => onChange({ ...c, op }))}
          <select
            aria-label={t("Form")}
            className={`${input} max-w-56`}
            value={c.form ?? ""}
            onChange={(e) => {
              const form = options.forms.find((x) => x.id === e.target.value);
              onChange({ type: "signup_form", op: c.op, ...(form ? { form: form.id, name: form.name } : {}) });
            }}
          >
            <option value="">{t("Any form")}</option>
            {c.form && !options.forms.some((x) => x.id === c.form) && <option value={c.form}>{c.name ?? t("Deleted")}</option>}
            {options.forms.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </>
      )}
      {c.type === "category" && (
        <>
          {pick(t("Rule"), c.op, [["has", t("bought from")], ["has_not", t("bought nothing from")]], (op) => onChange({ ...c, op }))}
          <select aria-label={t("Category")} className={`${input} max-w-56`} value={c.category} onChange={(e) => onChange({ ...c, category: e.target.value })}>
            <option value="">{options.categories.length ? t("Choose a category") : t("No categories yet: they come with your shop's products")}</option>
            {[...new Set([...options.categories, ...(c.category ? [c.category] : [])])].map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
          <Days optional days={c.days} onChange={(days) => onChange({ type: "category", op: c.op, category: c.category, ...(days ? { days } : {}) })} />
        </>
      )}
      {c.type === "average_order" && (
        <>
          {pick(t("Rule"), c.op, [["at_least", t("at least")], ["at_most", t("at most")]], (op) => onChange({ ...c, op }))}
          <input aria-label={t("Amount")} type="number" min={0} step="any" className={`${input} w-24`} value={c.amount} onChange={(e) => onChange({ ...c, amount: Math.max(0, Number(e.target.value) || 0) })} />
        </>
      )}
      {c.type === "segment" && (
        <>
          {pick(t("Rule"), c.op, [["in", t("is in")], ["not_in", t("is not in")]], (op) => onChange({ ...c, op }))}
          <select
            aria-label={t("Other saved filter")}
            className={`${input} max-w-56`}
            value={c.segment}
            onChange={(e) => onChange({ type: "segment", op: c.op, segment: e.target.value, name: options.segments.find((x) => x.id === e.target.value)?.name ?? "" })}
          >
            <option value="">{options.segments.length ? t("Choose a saved filter") : t("No other saved filters yet")}</option>
            {c.segment && !options.segments.some((x) => x.id === c.segment) && <option value={c.segment}>{t("{name} (deleted)", { name: c.name })}</option>}
            {options.segments.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </>
      )}
      {c.type === "engagement" && (
        <>
          {pick(t("Rule"), c.op, [["at_least", t("at least")], ["at_most", t("at most")]], (op) => onChange({ ...c, op }))}
          <input aria-label={t("Score")} type="number" min={0} max={100} className={`${input} w-20`} value={c.score} onChange={(e) => onChange({ ...c, score: Math.min(100, whole(e.target.value, 0)) })} />
          <span className="text-[13px] text-muted">{t("out of 100")}</span>
        </>
      )}
      {c.type === "moved_group" && (
        <>
          {pick(t("To group"), c.to, CUSTOMER_GROUPS.map((g) => [g, t(GROUP_LABEL[g])]), (to) => onChange({ ...c, to }))}
          <span className="text-[13px] text-muted">{t("from")}</span>
          {pick(t("From group"), c.from ?? "", [["", t("any group")], ...CUSTOMER_GROUPS.filter((g) => g !== c.to).map((g) => [g, t(GROUP_LABEL[g])] as [string, string])], (from) => onChange({ type: "moved_group", to: c.to, ...(from ? { from: from as typeof c.to } : {}), days: c.days }))}
          <Days days={c.days} onChange={(days) => onChange({ ...c, days: days ?? 30 })} />
        </>
      )}
      {c.type === "tag" && (
        <>
          {pick(t("Tag rule"), c.op, [["has", t("has tag")], ["has_not", t("does not have tag")]], (op) => onChange({ ...c, op }))}
          <input aria-label={t("Tag")} list={`${id}-tags`} className={`${input} w-32`} value={c.tag} placeholder={t("vip")} onChange={(e) => onChange({ ...c, tag: e.target.value })} />
          <datalist id={`${id}-tags`}>
            {options.tags.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </>
      )}
      {c.type === "field" && (
        <>
          <input aria-label={t("Field")} list="filter-fields" className={`${input} w-32`} value={c.field} onChange={(e) => onChange({ ...c, field: e.target.value })} />
          <datalist id="filter-fields">
            {fields.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
          <select
            aria-label={t("Rule")}
            className={input}
            value={c.op}
            onChange={(e) => {
              const op = e.target.value as (typeof FIELD_OPS)[number][0];
              onChange(op === "is_set" || op === "is_not_set" ? { type: "field", field: c.field, op } : { type: "field", field: c.field, op, value: "value" in c ? c.value : "" });
            }}
          >
            {FIELD_OPS.map(([v, l]) => (
              <option key={v} value={v}>
                {t(l)}
              </option>
            ))}
          </select>
          {"value" in c && <input aria-label={t("Value")} className={`${input} w-36`} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} />}
        </>
      )}
      {c.type === "orders" && (
        <>
          {pick(t("Rule"), c.op, [["at_least", t("at least")], ["at_most", t("at most")], ["exactly", t("exactly")]], (op) => onChange({ ...c, op }))}
          <input aria-label={t("Number of orders")} type="number" min={0} className={`${input} w-20`} value={c.count} onChange={(e) => onChange({ ...c, count: whole(e.target.value, 0) })} />
          <Days optional days={c.days} onChange={(days) => onChange({ type: "orders", op: c.op, count: c.count, ...(days ? { days } : {}) })} />
        </>
      )}
      {c.type === "spent" && (
        <>
          {pick(t("Rule"), c.op, [["at_least", t("at least")], ["at_most", t("at most")]], (op) => onChange({ ...c, op }))}
          <input aria-label={t("Amount")} type="number" min={0} step="any" className={`${input} w-24`} value={c.amount} onChange={(e) => onChange({ ...c, amount: Math.max(0, Number(e.target.value) || 0) })} />
          <Days optional days={c.days} onChange={(days) => onChange({ type: "spent", op: c.op, amount: c.amount, ...(days ? { days } : {}) })} />
        </>
      )}
      {c.type === "bought" && (
        <>
          {pick(t("Rule"), c.op, [["has", t("bought")], ["has_not", t("did not buy")]], (op) => onChange({ ...c, op }))}
          <select
            aria-label={t("Product")}
            className={`${input} max-w-56`}
            value={c.product}
            onChange={(e) => {
              const p = products.find((x) => x.id === e.target.value);
              onChange({ type: "bought", op: c.op, product: e.target.value, ...(p ? { name: p.name } : {}), ...(c.days ? { days: c.days } : {}) });
            }}
          >
            <option value="">{products.length ? t("Choose a product") : t("No products yet: connect a shop in Settings")}</option>
            {c.product && !products.some((p) => p.id === c.product) && <option value={c.product}>{c.name ?? t("Product {id}", { id: c.product })}</option>}
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            {products.length >= 2000 && <option disabled>{t("Only your 2,000 most recently changed products are listed")}</option>}
          </select>
          <Days optional days={c.days} onChange={(days) => onChange({ type: "bought", op: c.op, product: c.product, ...(c.name ? { name: c.name } : {}), ...(days ? { days } : {}) })} />
        </>
      )}
      {c.type === "visited" && (
        <>
          {pick(t("Rule"), c.op, [["has", t("visited")], ["has_not", t("did not visit")]], (op) => onChange({ ...c, op }))}
          <Days days={c.days} onChange={(days) => onChange({ ...c, days: days ?? 30 })} />
        </>
      )}
      {c.type === "viewed_product" && (
        <>
          {pick(t("Rule"), c.op, [["has", t("viewed")], ["has_not", t("did not view")]], (op) => onChange({ ...c, op }))}
          <input aria-label={t("Product name contains")} className={`${input} w-36`} value={c.text} placeholder={t("sencha")} onChange={(e) => onChange({ ...c, text: e.target.value })} />
          <Days days={c.days} onChange={(days) => onChange({ ...c, days: days ?? 30 })} />
        </>
      )}
      {c.type === "email" && (
        <>
          {pick(t("Rule"), c.op, [["opened", t("opened an email")], ["clicked", t("clicked in an email")], ["not_opened", t("opened no email")]], (op) => onChange({ ...c, op }))}
          <Days days={c.days} onChange={(days) => onChange({ ...c, days: days ?? 30 })} />
        </>
      )}
      {c.type === "quiet" && pick(t("Rule"), c.op, [["is", t("yes")], ["is_not", t("no")]], (op) => onChange({ ...c, op }))}
      {c.type === "added" && (
        <>
          {pick(t("Rule"), c.op, [["within", t("in the last")], ["before", t("more than")]], (op) => onChange({ ...c, op }))}
          <input aria-label={t("Days")} type="number" min={1} max={3650} className={`${input} w-20`} value={c.days} onChange={(e) => onChange({ ...c, days: whole(e.target.value, 1) })} />
          <span className="text-[13px] text-muted">{c.op === "within" ? t("days") : t("days ago")}</span>
        </>
      )}
      {c.type === "churn_risk" && pick(t("Risk"), c.risk, [["high", t("is high")], ["medium", t("is medium")], ["low", t("is low")]], (risk) => onChange({ ...c, risk }))}
      {c.type === "customer_group" && pick(t("Group"), c.group, CUSTOMER_GROUPS.map((g) => [g, t(GROUP_LABEL[g])]), (group) => onChange({ ...c, group }))}
      {c.type === "next_order" && (
        <>
          <span className="text-[13px] text-muted">{t("within")}</span>
          <input aria-label={t("Days")} type="number" min={1} max={3650} className={`${input} w-20`} value={c.days} onChange={(e) => onChange({ ...c, days: whole(e.target.value, 1) })} />
          <span className="text-[13px] text-muted">{t("days, or overdue")}</span>
        </>
      )}
      {c.type === "expected_spend" && (
        <>
          <span className="text-[13px] text-muted">{t("at least")}</span>
          <input aria-label={t("Amount")} type="number" min={0} className={`${input} w-24`} value={c.min} onChange={(e) => onChange({ ...c, min: Math.max(0, Number(e.target.value) || 0) })} />
          <span className="text-[13px] text-muted">{t("in the next 12 months")}</span>
        </>
      )}
      <button type="button" aria-label={t("Remove condition")} onClick={onRemove} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-mist hover:text-stamp">
        <Trash2 size={15} />
      </button>
    </div>
  );
}
