"use client";

import { useConfirm } from "@/components/confirm";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Dialog, field, primary, quiet } from "@/app/(app)/forms/forms-client";
import { deleteTopicAction, saveTopicAction } from "./topic-actions";
import { useT } from "@/components/i18n";

export type TopicRow = { id: string; name: string; description: string; campaigns: number; optedOut: number };

export function TopicsPanel({ rows }: { rows: TopicRow[] }) {
  const t = useT();
  const [open, setOpen] = useState<TopicRow | "new" | null>(null);
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <p className="max-w-[70ch] text-[13px] text-muted">
          {t("Topics let people keep the emails they want and drop the rest, instead of unsubscribing from everything. Everyone subscribed gets every topic until they say no. Give a campaign a topic in its first step.")}
        </p>
        <button type="button" className={primary} onClick={() => setOpen("new")}>
          <Plus size={15} /> {t("New topic")}
        </button>
      </div>
      {rows.length ? (
        <ul className="divide-y divide-line">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div>
                <p className="font-medium">{row.name}</p>
                <p className="text-xs text-muted">
                  {row.description ? `${row.description} · ` : ""}
                  {t("{out, plural, one {# person said} other {# people said}} no · {n, plural, one {# campaign} other {# campaigns}}", { out: row.optedOut, n: row.campaigns })}
                </p>
              </div>
              <button type="button" className="text-[13px] font-semibold text-blue hover:underline" onClick={() => setOpen(row)} aria-label={t("Change topic {name}", { name: row.name })}>
                {t("Change")}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 py-10 text-center text-muted">{t("No topics yet. Without topics, the link at the bottom of each email simply unsubscribes.")}</p>
      )}
      {open && <TopicDialog row={open === "new" ? null : open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function TopicDialog({ row, onClose }: { row: TopicRow | null; onClose: () => void }) {
  const t = useT();
  const ask = useConfirm();
  const router = useRouter();
  const [name, setName] = useState(row?.name ?? "");
  const [description, setDescription] = useState(row?.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const done = (r: { ok: true } | { ok: false; error: string }) => {
    if (!r.ok) return setError(r.error);
    router.refresh();
    onClose();
  };
  return (
    <Dialog label={row ? t("Change topic") : t("New topic")} title={row ? t("Change topic") : t("New topic")} onClose={onClose} unsaved={name !== (row?.name ?? "") || description !== (row?.description ?? "")}>
      <label className="block">
        <span className="mb-1 block text-[13px] font-medium">{t("Name")}</span>
        <input id="topic-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Offers")} className={field} />
      </label>
      <label className="block">
        <span className="mb-1 block text-[13px] font-medium">{t("What it is about")}</span>
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("Sales and discount codes, about twice a month")} className={field} />
        <span className="mt-1 block text-xs text-muted">{t("Shown to people when they choose what to get.")}</span>
      </label>
      {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          <button type="button" disabled={pending} className={primary} onClick={() => start(async () => done(await saveTopicAction(row?.id ?? null, { name, description })))}>
            {row ? t("Save") : t("Add topic")}
          </button>
          <button type="button" className={quiet} onClick={onClose}>
            {t("Cancel")}
          </button>
        </div>
        {row && (
          <button
            type="button"
            disabled={pending}
            className="text-[13px] font-semibold text-stamp hover:underline"
            onClick={async () => {
              if (await ask(t('Remove the topic "{name}"? Campaigns about it keep going, without a topic.', { name: row.name }), t("Remove"))) start(async () => done(await deleteTopicAction(row.id)));
            }}
          >
            {t("Remove")}
          </button>
        )}
      </div>
    </Dialog>
  );
}
