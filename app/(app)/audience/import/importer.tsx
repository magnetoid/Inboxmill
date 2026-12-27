"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Check, FileUp, LoaderCircle } from "lucide-react";
import { Panel } from "@/components/ui";
import type { Mapping, Target } from "@/lib/contacts/import";
import { importProgress, readHeader, startImport } from "./actions";
import { decodeCsv } from "./decode";
import { useFormat, useLocale, useT } from "@/components/i18n";

type Progress = Awaited<ReturnType<typeof importProgress>>;
const MAX = 20 * 1024 * 1024;

const targetValue = (t: Target) => (typeof t === "object" ? "field" : t);

export function Importer() {
  const t = useT();
  const f = useFormat();
  const locale = useLocale();
  const fmt = (n: number) => f.number(n);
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

  const pick = async (picked: File | undefined) => {
    setError(null);
    if (!picked) return;
    if (picked.size > MAX) return setError(t("This file is too large. Split it and import in parts."));
    const csv = decodeCsv(await picked.arrayBuffer(), locale);
    start(async () => {
      const h = await readHeader(csv);
      if (!h.columns.length) return setError(t("This file looks empty."));
      setFile({ name: picked.name, csv });
      setHead(h);
      setMapping(h.mapping);
    });
  };

  if (importId) {
    const p = progress;
    const done = p?.status === "done";
    const counts = p ? { added: fmt(p.added), updated: fmt(p.updated), skipped: fmt(p.skipped) } : {};
    const pct = p && p.total ? Math.round(((p.added + p.updated + p.skipped) / p.total) * 100) : 0;
    return (
      <Panel>
        <div className="flex items-center gap-3">
          {done ? <Check className="text-leaf" /> : p?.status === "failed" ? null : <LoaderCircle className="animate-spin text-blue" />}
          <h2 className="font-display text-lg font-semibold">{done ? t("Import finished") : p?.status === "failed" ? t("Import failed") : t("Importing")}</h2>
        </div>
        {p?.status === "failed" ? (
          <p className="mt-3 text-stamp">{p.error ? t(p.error) : null}</p>
        ) : (
          <>
            <div className="mt-4 h-2 rounded-full bg-mist">
              <div className="h-full rounded-full bg-blue transition-all" style={{ width: `${done ? 100 : pct}%` }} />
            </div>
            {p && (
              <p className="num mt-3">
                {!done && p.total
                  ? t.rich("Added <b>{added}</b>, updated <b>{updated}</b>, skipped <b>{skipped}</b><muted> of {total, plural, one {{count} row} other {{count} rows}}</muted>", {
                      ...counts,
                      total: p.total,
                      count: fmt(p.total),
                      b: (c) => <b>{c}</b>,
                      muted: (c) => <span className="text-muted">{c}</span>,
                    })
                  : t.rich("Added <b>{added}</b>, updated <b>{updated}</b>, skipped <b>{skipped}</b>", { ...counts, b: (c) => <b>{c}</b> })}
              </p>
            )}
            {p && Object.keys(p.skipReasons).length > 0 && (
              <ul className="mt-2 text-[13px] text-muted">
                {Object.entries(p.skipReasons).map(([why, n]) => (
                  <li key={why}>
                    {t("{why}: {count}", { why: t(why), count: fmt(n) })}
                  </li>
                ))}
              </ul>
            )}
            {!done && <p className="mt-3 text-[13px] text-muted">{t("You can leave this page. The import keeps running.")}</p>}
          </>
        )}
        {done && (
          <Link href="/audience" className="mt-5 inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4]">
            {t("See contacts")}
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
          <span className="font-semibold">{t("Choose a CSV file")}</span>
          <span className="text-[13px] text-muted">{t("One row per contact, with a column for the email address. Up to 20 MB.")}</span>
          <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
        </label>
        {error && <p role="alert" className="mt-3 text-[13px] text-stamp">{error}</p>}
      </Panel>
    );

  const hasEmail = Object.values(mapping).includes("email");
  return (
    <Panel title={t("Match the columns in {file}", { file: file.name })}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-[13px]">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="pb-2 pr-4 font-medium">{t("Column in file")}</th>
              <th className="pb-2 pr-4 font-medium">{t("Import as")}</th>
              <th className="pb-2 font-medium">{t("Example")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {head.columns.map((c, i) => (
              <tr key={c + i}>
                <td className="py-2 pr-4 font-medium">{c || <span className="text-muted">{t("(no name)")}</span>}</td>
                <td className="py-2 pr-4">
                  <select
                    aria-label={t("Import {column} as", { column: c })}
                    value={targetValue(mapping[c] ?? "ignore")}
                    onChange={(e) => {
                      const v = e.target.value;
                      setMapping((m) => ({ ...m, [c]: v === "field" ? { field: c } : (v as Target) }));
                    }}
                    className="h-8 rounded-md border border-line bg-surface px-2"
                  >
                    <option value="email">{t("Email")}</option>
                    <option value="firstName">{t("First name")}</option>
                    <option value="lastName">{t("Last name")}</option>
                    <option value="tags">{t("Tags")}</option>
                    <option value="status">{t("Email status")}</option>
                    <option value="phone">{t("Phone number")}</option>
                    <option value="smsConsent">{t("Agreed to SMS (yes or no)")}</option>
                    <option value="whatsappConsent">{t("Agreed to WhatsApp (yes or no)")}</option>
                    <option value="field">{t("Extra field “{column}”", { column: c })}</option>
                    <option value="ignore">{t("Do not import")}</option>
                  </select>
                </td>
                <td className="max-w-[220px] truncate py-2 text-muted">{head.sample.map((r) => r[i]).filter(Boolean).slice(0, 2).join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!hasEmail && <p className="mt-3 text-[13px] text-stamp">{t("Choose which column holds the email address.")}</p>}
      <label className="mt-5 flex items-start gap-2.5 rounded-xl bg-wheat-soft p-3">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 accent-blue" />
        <span className="text-[13px] font-medium">{t("These people agreed to receive email from me.")}</span>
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
          {t("Import contacts")}
        </button>
        <button onClick={() => (setHead(null), setFile(null))} className="inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist">
          {t("Choose another file")}
        </button>
      </div>
    </Panel>
  );
}
