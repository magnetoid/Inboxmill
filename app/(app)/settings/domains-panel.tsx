"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { Badge, type Tone } from "@/components/ui";
import type { DomainReport, Status } from "@/lib/domains/check";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { addDomainAction, recheckDomainAction, removeDomainAction } from "./domain-actions";

export type DomainRow = { id: string; name: string; selector: string | null; status: string; report: DomainReport | null; checkedAt: string | null };

const TONE: Record<string, Tone> = { pass: "leaf", warn: "wheat", fail: "stamp", unknown: "grey", unchecked: "grey" };
const WORD: Record<string, string> = { pass: "Ready", warn: "Works, could be better", fail: "Needs fixing", unknown: "Could not check", unchecked: "Not checked yet" };

function AddDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [selector, setSelector] = useState("");
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  return (
    <Dialog label="Add a sending domain" title="Add a sending domain" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await addDomainAction(name, selector);
            if ("error" in r) return setError(r.error);
            router.refresh();
            onClose();
          });
        }}
      >
        <div>
          <label htmlFor="domain-name" className="mb-1 block text-[13px] font-medium">Domain</label>
          <input id="domain-name" aria-describedby="domain-name-help" value={name} onChange={(e) => setName(e.target.value)} placeholder="mail.example.com" className={field} autoFocus />
          <p id="domain-name-help" className="mt-1 text-xs text-muted">The part after the @ in your from address.</p>
        </div>
        <div>
          <label htmlFor="domain-dkim" className="mb-1 block text-[13px] font-medium">DKIM name (optional)</label>
          <input id="domain-dkim" aria-describedby="domain-dkim-help" value={selector} onChange={(e) => setSelector(e.target.value)} placeholder="s1" className={field} />
          <p id="domain-dkim-help" className="mt-1 text-xs text-muted">The part before ._domainkey in the record your provider gave you. Left empty, Inboxmill looks under the common names.</p>
        </div>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex gap-3">
          <button disabled={busy} className={primary}>{busy ? "Checking" : "Add and check"}</button>
          <button type="button" onClick={onClose} className={quiet}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}

function Line({ name, check }: { name: string; check: { status: Status; note: string; record?: string } }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[90px_1fr]">
      <span><Badge tone={TONE[check.status]}>{name}</Badge></span>
      <div className="text-[13px]">
        <p>{check.note}</p>
        {check.record && <code className="mt-1 block break-all text-xs text-muted">{check.record}</code>}
      </div>
    </div>
  );
}

/** The domains the owner sends from, and whether their DNS is in order. */
export function DomainsPanel({ rows, fromDomain }: { rows: DomainRow[]; fromDomain: string | null }) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const missing = fromDomain && !rows.some((r) => r.name === fromDomain);
  return (
    <div className="px-5 pb-5 pt-2">
      {rows.length === 0 ? (
        <p className="text-[13px] text-muted">Add the domain you send from. Inboxmill checks its SPF, DKIM and DMARC records, and checks again every day.</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((d) => (
            <li key={d.id} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button type="button" onClick={() => setOpen(open === d.id ? null : d.id)} className="text-left" aria-expanded={open === d.id}>
                  <p className="font-medium">{d.name}</p>
                  <p className="text-xs text-muted">
                    {WORD[d.status] ?? d.status}
                    {d.checkedAt ? `, checked ${new Date(d.checkedAt).toLocaleString("en-IE")}` : ""}
                  </p>
                </button>
                <div className="flex items-center gap-1.5">
                  {d.report && (["spf", "dkim", "dmarc"] as const).map((k) => <Badge key={k} tone={TONE[d.report![k].status]}>{k.toUpperCase()}</Badge>)}
                  <button type="button" disabled={busy} aria-label={`Check ${d.name} again`} onClick={() => start(async () => { await recheckDomainAction(d.id); router.refresh(); })} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist disabled:opacity-50">
                    <RefreshCw size={14} />
                  </button>
                  <button type="button" disabled={busy} aria-label={`Remove ${d.name}`} onClick={() => start(async () => { await removeDomainAction(d.id); router.refresh(); })} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist disabled:opacity-50">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              {open === d.id && d.report && (
                <div className="mt-3 space-y-3 rounded-xl bg-mist p-4">
                  <Line name="SPF" check={d.report.spf} />
                  <Line name="DKIM" check={d.report.dkim} />
                  <Line name="DMARC" check={d.report.dmarc} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {missing && <p className="mt-3 text-[13px] text-[#8a5d0c]">Your from address uses {fromDomain}, which is not on this list yet.</p>}
      <button type="button" onClick={() => setAdding(true)} className={`mt-4 inline-flex items-center gap-1.5 ${quiet}`}>
        <Plus size={15} /> Add a domain
      </button>
      {adding && <AddDialog onClose={() => setAdding(false)} />}
    </div>
  );
}
