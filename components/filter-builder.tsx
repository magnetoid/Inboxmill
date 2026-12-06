"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { Condition, Filter } from "@/lib/contacts/filter-types";
import { previewCount } from "@/app/(app)/audience/actions";

const FIELD_OPS = [
  ["equals", "is"],
  ["not_equals", "is not"],
  ["contains", "contains"],
  ["is_set", "is filled in"],
  ["is_not_set", "is empty"],
] as const;

const input = "h-8 rounded-md border border-line bg-surface px-2 text-[13px]";

function ConditionRow({ c, onChange, onRemove, fields }: { c: Condition; onChange: (c: Condition) => void; onRemove: () => void; fields: string[] }) {
  const kind = c.type === "tag" ? "tag" : "field";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select
        aria-label="Condition type"
        className={input}
        value={kind}
        onChange={(e) =>
          onChange(e.target.value === "tag" ? { type: "tag", op: "has", tag: "" } : { type: "field", field: "email", op: "contains", value: "" })
        }
      >
        <option value="field">Field</option>
        <option value="tag">Tag</option>
      </select>
      {c.type === "tag" ? (
        <>
          <select aria-label="Tag rule" className={input} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as "has" | "has_not" })}>
            <option value="has">has tag</option>
            <option value="has_not">does not have tag</option>
          </select>
          <input aria-label="Tag" className={`${input} w-32`} value={c.tag} placeholder="vip" onChange={(e) => onChange({ ...c, tag: e.target.value })} />
        </>
      ) : (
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
              const op = e.target.value as Condition["op"];
              onChange(op === "is_set" || op === "is_not_set" ? { type: "field", field: c.field, op } : { type: "field", field: c.field, op: op as "equals", value: "value" in c ? c.value : "" });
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
      <button type="button" aria-label="Remove condition" onClick={onRemove} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-mist hover:text-stamp">
        <Trash2 size={15} />
      </button>
    </div>
  );
}

function Group({ value, onChange, depth, fields }: { value: Filter; onChange: (f: Filter) => void; depth: number; fields: string[] }) {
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
                <Group value={c} onChange={(g) => set(i, g)} depth={depth + 1} fields={fields} />
              </div>
              <button type="button" aria-label="Remove group" onClick={() => remove(i)} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-mist hover:text-stamp">
                <Trash2 size={15} />
              </button>
            </div>
          ) : (
            <ConditionRow key={i} c={c} onChange={(n) => set(i, n)} onRemove={() => remove(i)} fields={fields} />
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
      <Group value={value} onChange={onChange} depth={1} fields={allFields} />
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
