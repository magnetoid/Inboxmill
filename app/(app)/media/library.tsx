"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Thumb, UploadButton } from "@/components/media-picker";
import { Panel } from "@/components/ui";
import type { MediaView } from "@/lib/media/service";
import { CopyBox, Dialog, field, primary, quiet } from "../forms/forms-client";
import { deleteMediaAction, setAltAction } from "./actions";

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function Details({ m, onClose }: { m: MediaView; onClose: () => void }) {
  const router = useRouter();
  const [alt, setAlt] = useState(m.alt);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog label={m.filename} title={m.filename} onClose={onClose}>
      <div className="max-h-64 overflow-hidden rounded-lg bg-mist">{m.kind === "video" ? <video src={m.url} controls className="max-h-64 w-full" /> : <Thumb m={m} />}</div>
      <p className="text-xs text-muted">
        {size(m.size)}
        {m.width && m.height ? `, ${m.width} × ${m.height} pixels` : ""}
      </p>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            await setAltAction(m.id, alt);
            router.refresh();
            onClose();
          });
        }}
      >
        <label className="block text-[13px] font-medium">
          Description
          <input className={`${field} mt-1`} value={alt} onChange={(e) => setAlt(e.target.value)} maxLength={500} placeholder="What it shows, for people who cannot see it" />
        </label>
        <CopyBox label="Public address" text={m.url} />
        {error && (
          <p role="alert" className="text-[13px] text-stamp">
            {error}
          </p>
        )}
        <div className="flex justify-between gap-2">
          <button
            type="button"
            className={quiet}
            disabled={pending}
            onClick={() => {
              if (!confirm(`Delete ${m.filename}? This cannot be undone.`)) return;
              start(async () => {
                const r = await deleteMediaAction(m.id);
                if ("error" in r) return setError(r.error);
                router.refresh();
                onClose();
              });
            }}
          >
            Delete
          </button>
          <button type="submit" className={primary} disabled={pending}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function Library({ items }: { items: MediaView[] }) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const current = items.find((m) => m.id === open);
  return (
    <Panel>
      <UploadButton onDone={() => router.refresh()} />
      {items.length === 0 ? (
        <p className="mt-4 text-[13.5px] text-muted">Nothing uploaded yet.</p>
      ) : (
        <ul className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
          {items.map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => setOpen(m.id)} className="block w-full overflow-hidden rounded-lg border border-line text-left hover:border-blue">
                <span className="block aspect-square bg-mist">
                  <Thumb m={m} />
                </span>
                <span className="block truncate px-2 pt-1 text-xs font-medium">{m.filename}</span>
                <span className="block px-2 pb-1.5 text-xs text-muted">{size(m.size)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {current && <Details key={current.id} m={current} onClose={() => setOpen(null)} />}
    </Panel>
  );
}
