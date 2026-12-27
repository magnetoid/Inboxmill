"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/confirm";
import { Badge, type Tone } from "@/components/ui";
import type { DomainReport, Status } from "@/lib/domains/check";
import { useFormat, useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { addDomainAction, recheckDomainAction, removeDomainAction } from "./domain-actions";

export type DomainRow = { id: string; name: string; selector: string | null; status: string; report: DomainReport | null; checkedAt: string | null };

/** An example domain, the same in every language. */
const EXAMPLE_DOMAIN = "mail.example.com";
const TONE: Record<string, Tone> = { pass: "leaf", warn: "wheat", fail: "stamp", unknown: "grey", unchecked: "grey" };
const WORD: Record<string, string> = { pass: m("Ready"), warn: m("Works, could be better"), fail: m("Needs fixing"), unknown: m("Could not check"), unchecked: m("Not checked yet") };
/** toLocaleString() with no options: the date and the time with seconds. */
const LONG: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" };

function AddDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [name, setName] = useState("");
  const [selector, setSelector] = useState("");
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  return (
    <Dialog label={t("Add a sending domain")} title={t("Add a sending domain")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await addDomainAction(name, selector);
            if ("error" in r) return setError(t(r.error));
            router.refresh();
            onClose();
          });
        }}
      >
        <div>
          <label htmlFor="domain-name" className="mb-1 block text-[13px] font-medium">{t("Domain")}</label>
          <input id="domain-name" aria-describedby="domain-name-help" value={name} onChange={(e) => setName(e.target.value)} placeholder={EXAMPLE_DOMAIN} className={field} autoFocus />
          <p id="domain-name-help" className="mt-1 text-xs text-muted">{t("The part after the @ in your from address.")}</p>
        </div>
        <div>
          <label htmlFor="domain-dkim" className="mb-1 block text-[13px] font-medium">{t("DKIM name (optional)")}</label>
          <input id="domain-dkim" aria-describedby="domain-dkim-help" value={selector} onChange={(e) => setSelector(e.target.value)} placeholder="s1" className={field} />
          <p id="domain-dkim-help" className="mt-1 text-xs text-muted">{t("The part before ._domainkey in the record your provider gave you. Left empty, Inboxmill looks under the common names.")}</p>
        </div>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex gap-3">
          <button disabled={busy} className={primary}>{busy ? t("Checking") : t("Add and check")}</button>
          <button type="button" onClick={onClose} className={quiet}>{t("Cancel")}</button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * A note in the reader's language. Notes are saved in English with the report; the ones that carry a value
 * are matched here against the sentence they were made from.
 */
function noteText(t: (english: string, values?: Record<string, string>) => string, domain: string, check: { note: string; selector?: string; policy?: string }): string {
  const { note, selector, policy } = check;
  if (selector && note === `DKIM key found under ${selector}.`) return t("DKIM key found under {selector}.", { selector });
  if (selector && note === `No DKIM key under ${selector}._domainkey.${domain}. Add the record your provider gave you.`)
    return t("No DKIM key under {selector}._domainkey.{domain}. Add the record your provider gave you.", { selector, domain });
  if (note === `No DMARC record. Gmail and Yahoo require one from bulk senders. Add a TXT record at _dmarc.${domain}, for a start: v=DMARC1; p=none`)
    return t("No DMARC record. Gmail and Yahoo require one from bulk senders. Add a TXT record at _dmarc.{domain}, for a start: v=DMARC1; p=none", { domain });
  if (policy && note === `DMARC policy ${policy}.`) return t("DMARC policy {policy}.", { policy });
  return t(note);
}

function Line({ name, domain, check }: { name: string; domain: string; check: { status: Status; note: string; record?: string; selector?: string; policy?: string } }) {
  const t = useT();
  return (
    <div className="grid gap-1 sm:grid-cols-[90px_1fr]">
      <span><Badge tone={TONE[check.status]}>{name}</Badge></span>
      <div className="text-[13px]">
        <p>{noteText(t, domain, check)}</p>
        {check.record && <code className="mt-1 block break-all text-xs text-muted">{check.record}</code>}
      </div>
    </div>
  );
}

/** The domains the owner sends from, and whether their DNS is in order. */
export function DomainsPanel({ rows, fromDomain }: { rows: DomainRow[]; fromDomain: string | null }) {
  const t = useT();
  const f = useFormat();
  const ask = useConfirm();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const missing = fromDomain && !rows.some((r) => r.name === fromDomain);
  return (
    <div className="px-5 pb-5 pt-2">
      {rows.length === 0 ? (
        <p className="text-[13px] text-muted">{t("Add the domain you send from. Inboxmill checks its SPF, DKIM and DMARC records, and checks again every day.")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((d) => (
            <li key={d.id} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button type="button" onClick={() => setOpen(open === d.id ? null : d.id)} className="text-left" aria-expanded={open === d.id}>
                  <p className="font-medium">{d.name}</p>
                  <p className="text-xs text-muted">
                    {WORD[d.status] ? t(WORD[d.status]) : d.status}
                    {d.checkedAt ? t(", checked {when}", { when: f.dateWith(d.checkedAt, LONG) }) : ""}
                  </p>
                </button>
                <div className="flex items-center gap-1.5">
                  {d.report && (["spf", "dkim", "dmarc"] as const).map((k) => <Badge key={k} tone={TONE[d.report![k].status]}>{k.toUpperCase()}</Badge>)}
                  <button type="button" disabled={busy} aria-label={t("Check {domain} again", { domain: d.name })} onClick={() => start(async () => { await recheckDomainAction(d.id); router.refresh(); })} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist disabled:opacity-50">
                    <RefreshCw size={14} />
                  </button>
                  <button type="button" disabled={busy} aria-label={t("Remove {domain}", { domain: d.name })} onClick={async () => {
                    if (await ask(t("Remove {domain}? Its checks stop. You can add it again later.", { domain: d.name }), t("Remove"))) start(async () => { await removeDomainAction(d.id); router.refresh(); });
                  }} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist disabled:opacity-50">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              {open === d.id && d.report && (
                <div className="mt-3 space-y-3 rounded-xl bg-mist p-4">
                  <Line name="SPF" domain={d.name} check={d.report.spf} />
                  <Line name="DKIM" domain={d.name} check={d.report.dkim} />
                  <Line name="DMARC" domain={d.name} check={d.report.dmarc} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {missing && <p className="mt-3 text-[13px] text-[#8a5d0c]">{t("Your from address uses {domain}, which is not on this list yet.", { domain: fromDomain })}</p>}
      <button type="button" onClick={() => setAdding(true)} className={`mt-4 inline-flex items-center gap-1.5 ${quiet}`}>
        <Plus size={15} /> {t("Add a domain")}
      </button>
      {adding && <AddDialog onClose={() => setAdding(false)} />}
    </div>
  );
}
