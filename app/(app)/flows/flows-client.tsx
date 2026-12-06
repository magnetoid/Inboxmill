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
];

/** The choice of what starts a flow. Used when making a flow and when changing its start. */
export function TriggerFields({ value, onChange, tags }: { value: Trigger; onChange: (t: Trigger) => void; tags: string[] }) {
  const pick = (type: string) => onChange(type === "tag_added" ? { type, tag: tags[0] ?? "" } : type === "no_order" ? { type, days: 90 } : ({ type } as Trigger));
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
      <p className="text-xs text-muted">{KINDS.find((k) => k.type === value.type)!.hint} A person goes through a flow once.</p>
    </div>
  );
}

export function NewFlowButton({ tags }: { tags: string[] }) {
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
            <TriggerFields value={trigger} onChange={setTrigger} tags={tags} />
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
