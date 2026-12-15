"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { Condition, Filter } from "@/lib/contacts/filter-types";
import type { FilterOptions } from "@/lib/contacts/filter-refs";
import { loadFilterOptions, previewCount } from "@/app/(app)/audience/actions";
import { useFormat, useT } from "@/components/i18n";
import { ConditionRow, input, NO_OPTIONS } from "@/components/filter-row";

function Group({ value, onChange, depth, fields, options }: { value: Filter; onChange: (f: Filter) => void; depth: number; fields: string[]; options: FilterOptions }) {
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
                <Group value={c} onChange={(g) => set(i, g)} depth={depth + 1} fields={fields} options={options} />
              </div>
              <button type="button" aria-label={t("Remove group")} onClick={() => remove(i)} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-mist hover:text-stamp">
                <Trash2 size={15} />
              </button>
            </div>
          ) : (
            <ConditionRow key={i} c={c} onChange={(n) => set(i, n)} onRemove={() => remove(i)} fields={fields} options={options} />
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

/** Filter editor with a live count of matching subscribed contacts. `self` is the saved filter being edited: it cannot be in itself. */
export function FilterBuilder({ value, onChange, fields = [], self }: { value: Filter; onChange: (f: Filter) => void; fields?: string[]; self?: string }) {
  const t = useT();
  const f = useFormat();
  const [n, setN] = useState<number | null>(null);
  const [bad, setBad] = useState(false);
  const [options, setOptions] = useState<FilterOptions>(NO_OPTIONS);
  useEffect(() => {
    loadFilterOptions()
      .then((o) => setOptions({ ...o, segments: o.segments.filter((x) => x.id !== self) }))
      .catch(() => {});
  }, [self]);
  const key = JSON.stringify(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      previewCount(JSON.parse(key))
        .then((c) => {
          if (c !== null) setN(c);
          setBad(c === null);
        })
        .catch(() => setBad(true));
    }, 350);
    return () => clearTimeout(timer);
  }, [key]);
  const allFields = [...new Set(["email", "first_name", "last_name", ...fields])];
  return (
    <div>
      <Group value={value} onChange={onChange} depth={1} fields={allFields} options={options} />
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
