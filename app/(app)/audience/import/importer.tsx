"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Check, FileUp, LoaderCircle } from "lucide-react";
import { Panel } from "@/components/ui";
import type { Mapping, Target } from "@/lib/contacts/import";
import { importProgress, readHeader, startImport } from "./actions";

type Progress = Awaited<ReturnType<typeof importProgress>>;
const MAX = 20 * 1024 * 1024;

const targetValue = (t: Target) => (typeof t === "object" ? "field" : t);
const fmt = (n: number) => n.toLocaleString("en-IE");

export function Importer() {
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [head, setHead] = useState<{ columns: string[]; sample: string[][] } | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importId, setImportId] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!importId) return;
    let stop = false;
    const tick = async () => {
      const p = await importProgress(importId);
      if (stop) return;
      setProgress(p);
      if (p && p.status !== "done" && p.status !== "failed") setTimeout(tick, 1000);
    };
    tick();
    return () => {
      stop = true;
    };
  }, [importId]);

  const pick = async (f: File | undefined) => {
    setError(null);
    if (!f) return;
    if (f.size > MAX) return setError("This file is too large. Split it and import in parts.");
    const csv = await f.text();
    start(async () => {
      const h = await readHeader(csv);
      if (!h.columns.length) return setError("This file looks empty.");
      setFile({ name: f.name, csv });
      setHead(h);
      setMapping(h.mapping);
    });
  };

  if (importId) {
    const p = progress;
    const done = p?.status === "done";
    const pct = p && p.total ? Math.round(((p.added + p.updated + p.skipped) / p.total) * 100) : 0;
    return (
      <Panel>
        <div className="flex items-center gap-3">
          {done ? <Check className="text-leaf" /> : p?.status === "failed" ? null : <LoaderCircle className="animate-spin text-blue" />}
          <h2 className="font-display text-lg font-semibold">{done ? "Import finished" : p?.status === "failed" ? "Import failed" : "Importing"}</h2>
        </div>
        {p?.status === "failed" ? (
          <p className="mt-3 text-stamp">{p.error}</p>
        ) : (
          <>
            <div className="mt-4 h-2 rounded-full bg-mist">
              <div className="h-full rounded-full bg-blue transition-all" style={{ width: `${done ? 100 : pct}%` }} />
            </div>
            {p && (
              <p className="num mt-3">
                Added <b>{fmt(p.added)}</b>, updated <b>{fmt(p.updated)}</b>, skipped <b>{fmt(p.skipped)}</b>
                {!done && p.total ? <span className="text-muted"> of {fmt(p.total)} rows</span> : null}
              </p>
            )}
            {p && Object.keys(p.skipReasons).length > 0 && (
              <ul className="mt-2 text-[13px] text-muted">
                {Object.entries(p.skipReasons).map(([why, n]) => (
                  <li key={why}>
                    {why}: {fmt(n)}
                  </li>
                ))}
              </ul>
            )}
            {!done && <p className="mt-3 text-[13px] text-muted">You can leave this page. The import keeps running.</p>}
          </>
        )}
        {done && (
          <Link href="/audience" className="mt-5 inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4]">
            See contacts
          </Link>
        )}
      </Panel>
    );
  }

  if (!head || !file)
    return (
      <Panel>
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-line px-6 py-12 text-center hover:border-blue hover:bg-blue-soft/30">
          {pending ? <LoaderCircle className="animate-spin text-blue" /> : <FileUp className="text-blue" />}
          <span className="font-semibold">Choose a CSV file</span>
          <span className="text-[13px] text-muted">One row per contact, with a column for the email address. Up to 20 MB.</span>
          <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
        </label>
        {error && <p role="alert" className="mt-3 text-[13px] text-stamp">{error}</p>}
      </Panel>
    );

  const hasEmail = Object.values(mapping).includes("email");
  return (
    <Panel title={`Match the columns in ${file.name}`}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-[13px]">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="pb-2 pr-4 font-medium">Column in file</th>
              <th className="pb-2 pr-4 font-medium">Import as</th>
              <th className="pb-2 font-medium">Example</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {head.columns.map((c, i) => (
              <tr key={c + i}>
                <td className="py-2 pr-4 font-medium">{c || <span className="text-muted">(no name)</span>}</td>
                <td className="py-2 pr-4">
                  <select
                    aria-label={`Import ${c} as`}
                    value={targetValue(mapping[c] ?? "ignore")}
                    onChange={(e) => {
                      const v = e.target.value;
                      setMapping((m) => ({ ...m, [c]: v === "field" ? { field: c } : (v as Target) }));
                    }}
                    className="h-8 rounded-md border border-line bg-surface px-2"
                  >
                    <option value="email">Email</option>
                    <option value="firstName">First name</option>
                    <option value="lastName">Last name</option>
                    <option value="tags">Tags</option>
                    <option value="phone">Phone number</option>
                    <option value="smsConsent">Agreed to SMS (yes or no)</option>
                    <option value="whatsappConsent">Agreed to WhatsApp (yes or no)</option>
                    <option value="field">Extra field “{c}”</option>
                    <option value="ignore">Do not import</option>
                  </select>
                </td>
                <td className="max-w-[220px] truncate py-2 text-muted">{head.sample.map((r) => r[i]).filter(Boolean).slice(0, 2).join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!hasEmail && <p className="mt-3 text-[13px] text-stamp">Choose which column holds the email address.</p>}
      <label className="mt-5 flex items-start gap-2.5 rounded-xl bg-wheat-soft p-3">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 accent-blue" />
        <span className="text-[13px] font-medium">These people agreed to receive email from me.</span>
      </label>
      {error && <p role="alert" className="mt-3 text-[13px] text-stamp">{error}</p>}
      <div className="mt-5 flex gap-2">
        <button
          disabled={!hasEmail || !consent || pending}
          onClick={() =>
            start(async () => {
              const r = await startImport({ fileName: file.name, csv: file.csv, mapping, consent });
              if ("error" in r) setError(r.error);
              else setImportId(r.id);
            })
          }
          className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50"
        >
          Import contacts
        </button>
        <button onClick={() => (setHead(null), setFile(null))} className="inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist">
          Choose another file
        </button>
      </div>
    </Panel>
  );
}
