"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, Film, Upload } from "lucide-react";
import { listMediaAction } from "@/app/(app)/media/actions";
import { Dialog, field, primary } from "@/app/(app)/forms/forms-client";
import type { MediaView } from "@/lib/media/service";

const ACCEPT = { image: "image/jpeg,image/png,image/gif,image/webp", any: "image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,application/pdf" };

export async function uploadFile(file: File): Promise<{ media: MediaView } | { error: string }> {
  try {
    const res = await fetch(`/api/media?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
    return await res.json();
  } catch {
    return { error: "The upload did not finish. Try again." };
  }
}

export function UploadButton({ onDone, imagesOnly = false }: { onDone: (m: MediaView) => void; imagesOnly?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Choose files"
        accept={imagesOnly ? ACCEPT.image : ACCEPT.any}
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          setBusy(true);
          setError(null);
          for (const f of files) {
            const r = await uploadFile(f);
            if ("error" in r) setError(`${f.name}: ${r.error}`);
            else onDone(r.media);
          }
          setBusy(false);
        }}
      />
      <button type="button" className={primary} disabled={busy} onClick={() => input.current?.click()}>
        <Upload size={15} /> {busy ? "Uploading" : "Upload"}
      </button>
      {error && (
        <p role="alert" className="text-[13px] text-stamp">
          {error}
        </p>
      )}
    </div>
  );
}

export function Thumb({ m }: { m: MediaView }) {
  if (m.kind === "image") return <img src={m.url} alt={m.alt || m.filename} loading="lazy" className="h-full w-full object-cover" />;
  const Icon = m.kind === "video" ? Film : FileText;
  return (
    <span className="grid h-full w-full place-items-center text-muted">
      <Icon size={28} aria-label={m.filename} />
    </span>
  );
}

/** Pick an uploaded file, or upload one. */
export function MediaPicker({ onPick, onClose, imagesOnly = false }: { onPick: (m: MediaView) => void; onClose: () => void; imagesOnly?: boolean }) {
  const [items, setItems] = useState<MediaView[] | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let current = true;
    const t = setTimeout(async () => {
      const r = await listMediaAction(query, imagesOnly ? "image" : undefined);
      if (current) setItems(r);
    }, 200);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [query, imagesOnly]);
  return (
    <Dialog label="Choose a file" title={imagesOnly ? "Choose a picture" : "Choose a file"} onClose={onClose} wide>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <input className={`${field} max-w-xs`} aria-label="Search files" placeholder="Search by name" value={query} onChange={(e) => setQuery(e.target.value)} />
        <UploadButton imagesOnly={imagesOnly} onDone={(m) => setItems((l) => [m, ...(l ?? [])])} />
      </div>
      {items?.length === 0 && <p className="py-6 text-center text-[13px] text-muted">{query ? "Nothing with that name." : "Nothing uploaded yet."}</p>}
      <ul className="grid max-h-[50vh] grid-cols-3 gap-3 overflow-y-auto sm:grid-cols-4">
        {items?.map((m) => (
          <li key={m.id}>
            <button type="button" onClick={() => onPick(m)} aria-label={`Choose ${m.filename}`} className="block w-full overflow-hidden rounded-lg border border-line text-left hover:border-blue">
              <span className="block aspect-square bg-mist">
                <Thumb m={m} />
              </span>
              <span className="block truncate px-2 py-1 text-xs">{m.filename}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
