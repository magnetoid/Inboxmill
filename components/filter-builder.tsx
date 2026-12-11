"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { Condition, Filter } from "@/lib/contacts/filter-types";
import { CUSTOMER_GROUPS, GROUP_LABEL } from "@/lib/predictions/groups";
import { previewCount, productOptions } from "@/app/(app)/audience/actions";

const FIELD_OPS = [
  ["equals", "is"],
  ["not_equals", "is not"],
  ["contains", "contains"],
  ["is_set", "is filled in"],
  ["is_not_set", "is empty"],
] as const;

const input = "h-8 rounded-md border border-line bg-surface px-2 text-[13px]";

type Product = { id: string; name: string };
const KINDS: [Condition["type"], string, () => Condition][] = [
  ["field", "Field", () => ({ type: "field", field: "email", op: "contains", value: "" })],
  ["tag", "Tag", () => ({ type: "tag", op: "has", tag: "" })],
  ["orders", "Orders", () => ({ type: "orders", op: "at_least", count: 1 })],
  ["spent", "Money spent", () => ({ type: "spent", op: "at_least", amount: 100 })],
  ["bought", "Bought a product", () => ({ type: "bought", op: "has", product: "" })],
  ["visited", "Visited the site", () => ({ type: "visited", op: "has", days: 30 })],
  ["viewed_product", "Viewed a product", () => ({ type: "viewed_product", op: "has", text: "", days: 30 })],
  ["email", "Email activity", () => ({ type: "email", op: "opened", days: 30 })],
  ["added", "Added", () => ({ type: "added", op: "within", days: 30 })],
  ["churn_risk", "Risk of losing them", () => ({ type: "churn_risk", risk: "high" })],
  ["customer_group", "Customer group", () => ({ type: "customer_group", group: "champions" })],
  ["next_order", "Next order expected", () => ({ type: "next_order", days: 14 })],
  ["expected_spend", "Expected spend", () => ({ type: "expected_spend", min: 100 })],
];
const whole = (v: string, min: number) => Math.max(min, Math.round(Number(v) || 0));

/** "ever" or "in the last N days". */
function Days({ days, onChange, optional }: { days?: number; onChange: (d?: number) => void; optional?: boolean }) {
  return (
    <>
      {optional ? (
        <select aria-label="When" className={input} value={days ? "last" : "ever"} onChange={(e) => onChange(e.target.value === "last" ? 30 : undefined)}>
          <option value="ever">ever</option>
          <option value="last">in the last</option>
        </select>
      ) : (
        <span className="text-[13px] text-muted">in the last</span>
      )}
      {days !== undefined && (
        <>
          <input aria-label="Days" type="number" min={1} max={3650} className={`${input} w-20`} value={days} onChange={(e) => onChange(whole(e.target.value, 1))} />
          <span className="text-[13px] text-muted">days</span>
        </>
      )}
    </>
  );
}

function ConditionRow({ c, onChange, onRemove, fields, products }: { c: Condition; onChange: (c: Condition) => void; onRemove: () => void; fields: string[]; products: Product[] }) {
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
      <select aria-label="Condition type" className={input} value={c.type} onChange={(e) => onChange(KINDS.find((k) => k[0] === e.target.value)![2]())}>
        {KINDS.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      {c.type === "tag" && (
        <>
          {pick("Tag rule", c.op, [["has", "has tag"], ["has_not", "does not have tag"]], (op) => onChange({ ...c, op }))}
          <input aria-label="Tag" className={`${input} w-32`} value={c.tag} placeholder="vip" onChange={(e) => onChange({ ...c, tag: e.target.value })} />
        </>
      )}
      {c.type === "field" && (
        <>
          <input aria-label="Field" list="filter-fields" className={`${input} w-32`} value={c.field} onChange={(e) => onChange({ ...c, field: e.target.value })} />
          <datalist id="filter-fields">
            {fields.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
          <select
            aria-label="Rule"
            className={input}
            value={c.op}
            onChange={(e) => {
              const op = e.target.value as (typeof FIELD_OPS)[number][0];
              onChange(op === "is_set" || op === "is_not_set" ? { type: "field", field: c.field, op } : { type: "field", field: c.field, op, value: "value" in c ? c.value : "" });
            }}
          >
            {FIELD_OPS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          {"value" in c && <input aria-label="Value" className={`${input} w-36`} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} />}
        </>
      )}
      {c.type === "orders" && (
        <>
          {pick("Rule", c.op, [["at_least", "at least"], ["at_most", "at most"], ["exactly", "exactly"]], (op) => onChange({ ...c, op }))}
          <input aria-label="Number of orders" type="number" min={0} className={`${input} w-20`} value={c.count} onChange={(e) => onChange({ ...c, count: whole(e.target.value, 0) })} />
          <Days optional days={c.days} onChange={(days) => onChange({ type: "orders", op: c.op, count: c.count, ...(days ? { days } : {}) })} />
        </>
      )}
      {c.type === "spent" && (
        <>
          {pick("Rule", c.op, [["at_least", "at least"], ["at_most", "at most"]], (op) => onChange({ ...c, op }))}
          <input aria-label="Amount" type="number" min={0} step="any" className={`${input} w-24`} value={c.amount} onChange={(e) => onChange({ ...c, amount: Math.max(0, Number(e.target.value) || 0) })} />
          <Days optional days={c.days} onChange={(days) => onChange({ type: "spent", op: c.op, amount: c.amount, ...(days ? { days } : {}) })} />
        </>
      )}
      {c.type === "bought" && (
        <>
          {pick("Rule", c.op, [["has", "bought"], ["has_not", "did not buy"]], (op) => onChange({ ...c, op }))}
          <select
            aria-label="Product"
            className={`${input} max-w-56`}
            value={c.product}
            onChange={(e) => {
              const p = products.find((x) => x.id === e.target.value);
              onChange({ type: "bought", op: c.op, product: e.target.value, ...(p ? { name: p.name } : {}), ...(c.days ? { days: c.days } : {}) });
            }}
          >
            <option value="">{products.length ? "Choose a product" : "No products yet: connect a shop in Settings"}</option>
            {c.product && !products.some((p) => p.id === c.product) && <option value={c.product}>{c.name ?? `Product ${c.product}`}</option>}
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            {products.length >= 2000 && <option disabled>Only your 2,000 most recently changed products are listed</option>}
          </select>
          <Days optional days={c.days} onChange={(days) => onChange({ type: "bought", op: c.op, product: c.product, ...(c.name ? { name: c.name } : {}), ...(days ? { days } : {}) })} />
        </>
      )}
      {c.type === "visited" && (
        <>
          {pick("Rule", c.op, [["has", "visited"], ["has_not", "did not visit"]], (op) => onChange({ ...c, op }))}
          <Days days={c.days} onChange={(days) => onChange({ ...c, days: days ?? 30 })} />
        </>
      )}
      {c.type === "viewed_product" && (
        <>
          {pick("Rule", c.op, [["has", "viewed"], ["has_not", "did not view"]], (op) => onChange({ ...c, op }))}
          <input aria-label="Product name contains" className={`${input} w-36`} value={c.text} placeholder="sencha" onChange={(e) => onChange({ ...c, text: e.target.value })} />
          <Days days={c.days} onChange={(days) => onChange({ ...c, days: days ?? 30 })} />
        </>
      )}
      {c.type === "email" && (
        <>
          {pick("Rule", c.op, [["opened", "opened an email"], ["clicked", "clicked in an email"], ["not_opened", "opened no email"]], (op) => onChange({ ...c, op }))}
          <Days days={c.days} onChange={(days) => onChange({ ...c, days: days ?? 30 })} />
        </>
      )}
      {c.type === "added" && (
        <>
          {pick("Rule", c.op, [["within", "in the last"], ["before", "more than"]], (op) => onChange({ ...c, op }))}
          <input aria-label="Days" type="number" min={1} max={3650} className={`${input} w-20`} value={c.days} onChange={(e) => onChange({ ...c, days: whole(e.target.value, 1) })} />
          <span className="text-[13px] text-muted">{c.op === "within" ? "days" : "days ago"}</span>
        </>
      )}
      {c.type === "churn_risk" && pick("Risk", c.risk, [["high", "is high"], ["medium", "is medium"], ["low", "is low"]], (risk) => onChange({ ...c, risk }))}
      {c.type === "customer_group" && pick("Group", c.group, CUSTOMER_GROUPS.map((g) => [g, GROUP_LABEL[g]]), (group) => onChange({ ...c, group }))}
      {c.type === "next_order" && (
        <>
          <span className="text-[13px] text-muted">within</span>
          <input aria-label="Days" type="number" min={1} max={3650} className={`${input} w-20`} value={c.days} onChange={(e) => onChange({ ...c, days: whole(e.target.value, 1) })} />
          <span className="text-[13px] text-muted">days, or overdue</span>
        </>
      )}
      {c.type === "expected_spend" && (
        <>
          <span className="text-[13px] text-muted">at least</span>
          <input aria-label="Amount" type="number" min={0} className={`${input} w-24`} value={c.min} onChange={(e) => onChange({ ...c, min: Math.max(0, Number(e.target.value) || 0) })} />
          <span className="text-[13px] text-muted">in the next 12 months</span>
        </>
      )}
      <button type="button" aria-label="Remove condition" onClick={onRemove} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-mist hover:text-stamp">
        <Trash2 size={15} />
      </button>
    </div>
  );
}

function Group({ value, onChange, depth, fields, products }: { value: Filter; onChange: (f: Filter) => void; depth: number; fields: string[]; products: Product[] }) {
  const set = (i: number, c: Condition | Filter) => onChange({ ...value, conditions: value.conditions.map((x, j) => (j === i ? c : x)) });
  const remove = (i: number) => onChange({ ...value, conditions: value.conditions.filter((_, j) => j !== i) });
  return (
    <div className={depth > 1 ? "rounded-lg border border-dashed border-line bg-mist/40 p-3" : ""}>
      <div className="mb-2 flex items-center gap-2 text-[13px]">
        <span className="text-muted">Match</span>
        <select aria-label="Match" className={input} value={value.match} onChange={(e) => onChange({ ...value, match: e.target.value as "all" | "any" })}>
          <option value="all">all of these</option>
          <option value="any">any of these</option>
        </select>
      </div>
      <div className="space-y-2">
        {value.conditions.map((c, i) =>
          "conditions" in c ? (
            <div key={i} className="flex items-start gap-1.5">
              <div className="flex-1">
                <Group value={c} onChange={(g) => set(i, g)} depth={depth + 1} fields={fields} products={products} />
              </div>
              <button type="button" aria-label="Remove group" onClick={() => remove(i)} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-mist hover:text-stamp">
                <Trash2 size={15} />
              </button>
            </div>
          ) : (
            <ConditionRow key={i} c={c} onChange={(n) => set(i, n)} onRemove={() => remove(i)} fields={fields} products={products} />
          ),
        )}
        {!value.conditions.length && <p className="text-[13px] text-muted">No conditions: everyone subscribed matches.</p>}
      </div>
      <div className="mt-2 flex gap-3">
        <button
          type="button"
          onClick={() => onChange({ ...value, conditions: [...value.conditions, { type: "field", field: "email", op: "contains", value: "" }] })}
          className="inline-flex items-center gap-1 text-[13px] font-semibold text-blue hover:underline"
        >
          <Plus size={14} /> Add condition
        </button>
        {depth < 3 && (
          <button
            type="button"
            onClick={() => onChange({ ...value, conditions: [...value.conditions, { version: 1, match: "any", conditions: [] }] })}
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-blue hover:underline"
          >
            <Plus size={14} /> Add group
          </button>
        )}
      </div>
    </div>
  );
}

/** Filter editor with a live count of matching subscribed contacts. */
export function FilterBuilder({ value, onChange, fields = [] }: { value: Filter; onChange: (f: Filter) => void; fields?: string[] }) {
  const [n, setN] = useState<number | null>(null);
  const [bad, setBad] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  useEffect(() => {
    productOptions().then(setProducts).catch(() => {});
  }, []);
  const key = JSON.stringify(value);
  useEffect(() => {
    const t = setTimeout(() => {
      previewCount(JSON.parse(key))
        .then((c) => {
          setN(c);
          setBad(false);
        })
        .catch(() => setBad(true));
    }, 350);
    return () => clearTimeout(t);
  }, [key]);
  const allFields = [...new Set(["email", "first_name", "last_name", ...fields])];
  return (
    <div>
      <Group value={value} onChange={onChange} depth={1} fields={allFields} products={products} />
      <p className="num mt-3 text-[13px]" aria-live="polite">
        {bad ? (
          <span className="text-stamp">Finish each condition to see who matches.</span>
        ) : n === null ? (
          <span className="text-muted">Counting</span>
        ) : (
          <>
            <span className="font-semibold">{n.toLocaleString("en-IE")}</span> <span className="text-muted">subscribed {n === 1 ? "contact matches" : "contacts match"}</span>
          </>
        )}
      </p>
    </div>
  );
}
