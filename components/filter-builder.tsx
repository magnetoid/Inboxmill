"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { Condition, Filter } from "@/lib/contacts/filter-types";
import { CUSTOMER_GROUPS, GROUP_LABEL } from "@/lib/predictions/groups";
import { previewCount, productOptions } from "@/app/(app)/audience/actions";
import { useFormat, useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";

const FIELD_OPS = [
  ["equals", m("is")],
  ["not_equals", m("is not")],
  ["contains", m("contains")],
  ["is_set", m("is filled in")],
  ["is_not_set", m("is empty")],
] as const;

const input = "h-8 rounded-md border border-line bg-surface px-2 text-[13px]";

type Product = { id: string; name: string };
const KINDS: [Condition["type"], string, () => Condition][] = [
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

function ConditionRow({ c, onChange, onRemove, fields, products }: { c: Condition; onChange: (c: Condition) => void; onRemove: () => void; fields: string[]; products: Product[] }) {
  const t = useT();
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
      <select aria-label={t("Condition type")} className={input} value={c.type} onChange={(e) => onChange(KINDS.find((k) => k[0] === e.target.value)![2]())}>
        {KINDS.map(([v, l]) => (
          <option key={v} value={v}>
            {t(l)}
          </option>
        ))}
      </select>
      {c.type === "tag" && (
        <>
          {pick(t("Tag rule"), c.op, [["has", t("has tag")], ["has_not", t("does not have tag")]], (op) => onChange({ ...c, op }))}
          <input aria-label={t("Tag")} className={`${input} w-32`} value={c.tag} placeholder={t("vip")} onChange={(e) => onChange({ ...c, tag: e.target.value })} />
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

function Group({ value, onChange, depth, fields, products }: { value: Filter; onChange: (f: Filter) => void; depth: number; fields: string[]; products: Product[] }) {
  const t = useT();
  const set = (i: number, c: Condition | Filter) => onChange({ ...value, conditions: value.conditions.map((x, j) => (j === i ? c : x)) });
  const remove = (i: number) => onChange({ ...value, conditions: value.conditions.filter((_, j) => j !== i) });
  return (
    <div className={depth > 1 ? "rounded-lg border border-dashed border-line bg-mist/40 p-3" : ""}>
      <div className="mb-2 flex items-center gap-2 text-[13px]">
        <span className="text-muted">{t("Match")}</span>
        <select aria-label={t("Match")} className={input} value={value.match} onChange={(e) => onChange({ ...value, match: e.target.value as "all" | "any" })}>
          <option value="all">{t("all of these")}</option>
          <option value="any">{t("any of these")}</option>
        </select>
      </div>
      <div className="space-y-2">
        {value.conditions.map((c, i) =>
          "conditions" in c ? (
            <div key={i} className="flex items-start gap-1.5">
              <div className="flex-1">
                <Group value={c} onChange={(g) => set(i, g)} depth={depth + 1} fields={fields} products={products} />
              </div>
              <button type="button" aria-label={t("Remove group")} onClick={() => remove(i)} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-mist hover:text-stamp">
                <Trash2 size={15} />
              </button>
            </div>
          ) : (
            <ConditionRow key={i} c={c} onChange={(n) => set(i, n)} onRemove={() => remove(i)} fields={fields} products={products} />
          ),
        )}
        {!value.conditions.length && <p className="text-[13px] text-muted">{t("No conditions: everyone subscribed matches.")}</p>}
      </div>
      <div className="mt-2 flex gap-3">
        <button
          type="button"
          onClick={() => onChange({ ...value, conditions: [...value.conditions, { type: "field", field: "email", op: "contains", value: "" }] })}
          className="inline-flex items-center gap-1 text-[13px] font-semibold text-blue hover:underline"
        >
          <Plus size={14} /> {t("Add condition")}
        </button>
        {depth < 3 && (
          <button
            type="button"
            onClick={() => onChange({ ...value, conditions: [...value.conditions, { version: 1, match: "any", conditions: [] }] })}
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-blue hover:underline"
          >
            <Plus size={14} /> {t("Add group")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Filter editor with a live count of matching subscribed contacts. */
export function FilterBuilder({ value, onChange, fields = [] }: { value: Filter; onChange: (f: Filter) => void; fields?: string[] }) {
  const t = useT();
  const f = useFormat();
  const [n, setN] = useState<number | null>(null);
  const [bad, setBad] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  useEffect(() => {
    productOptions().then(setProducts).catch(() => {});
  }, []);
  const key = JSON.stringify(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      previewCount(JSON.parse(key))
        .then((c) => {
          setN(c);
          setBad(false);
        })
        .catch(() => setBad(true));
    }, 350);
    return () => clearTimeout(timer);
  }, [key]);
  const allFields = [...new Set(["email", "first_name", "last_name", ...fields])];
  return (
    <div>
      <Group value={value} onChange={onChange} depth={1} fields={allFields} products={products} />
      <p className="num mt-3 text-[13px]" aria-live="polite">
        {bad ? (
          <span className="text-stamp">{t("Finish each condition to see who matches.")}</span>
        ) : n === null ? (
          <span className="text-muted">{t("Counting")}</span>
        ) : (
          t.rich("<b>{count}</b> <muted>subscribed {n, plural, one {contact matches} other {contacts match}}</muted>", {
            n,
            count: f.number(n),
            b: (c) => <span className="font-semibold">{c}</span>,
            muted: (c) => <span className="text-muted">{c}</span>,
          })
        )}
      </p>
    </div>
  );
}
