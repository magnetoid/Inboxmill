"use client";

import { useEffect, useState, useTransition } from "react";
import { Copy, KeyRound, ListChecks, X } from "lucide-react";
import { Badge } from "@/components/ui";
import { createKeyAction, listActionsAction, revokeKeyAction, type ActionRow } from "./agent-actions";

export type KeyRow = { id: string; name: string; prefix: string; access: "read" | "prepare"; createdAt: string; lastUsedAt: string | null; revoked: boolean };

const field = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
const quiet = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";
const primary = "inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50";
const when = (iso: string) => new Date(iso).toLocaleString("en-IE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const accessLabel = { read: "Read only", prepare: "Read and prepare" } as const;

function Dialog({ label, title, onClose, wide, children }: { label: string; title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-20 grid place-items-center overflow-y-auto bg-ink/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()} className={`w-full ${wide ? "max-w-3xl" : "max-w-lg"} space-y-4 rounded-2xl bg-surface p-6 shadow-xl`}>
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl font-semibold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-mist">
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function CreateKeyDialog({ address, api, onClose }: { address: string; api: string; onClose: () => void }) {
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();

  if (secret)
    return (
      <Dialog label="New agent key" title="Your new key" onClose={onClose}>
        <p className="text-[13px] font-medium text-stamp">Copy it now. You will not see this key again.</p>
        <div className="flex gap-2">
          <input readOnly aria-label="Key" value={secret} onFocus={(e) => e.currentTarget.select()} className={`${field} num`} />
          <button
            type="button"
            className={quiet}
            onClick={() => navigator.clipboard.writeText(secret).then(() => setCopied(true), () => setCopied(false))}
          >
            <Copy size={14} /> {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <p className="text-[13px] text-muted">
          Give the agent this address and the key as a bearer token:
          <span className="num mt-1 block break-all text-ink">{address}</span>
        </p>
        <p className="text-[13px] text-muted">
          Or use it with the REST API, as <span className="num text-ink">Authorization: Bearer …</span>:
          <span className="num mt-1 block break-all text-ink">{api}</span>
        </p>
        <button type="button" onClick={onClose} className={primary}>
          Done
        </button>
      </Dialog>
    );

  return (
    <Dialog label="Create an agent key" title="Create a key" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          start(async () => {
            const r = await createKeyAction({ name: String(data.get("name") ?? ""), access: String(data.get("access") ?? "") });
            if ("error" in r) setError(r.error);
            else setSecret(r.secret);
          });
        }}
      >
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">Name</span>
          <input name="name" autoFocus placeholder="Janus" className={field} />
          <span className="mt-1 block text-xs text-muted">Which agent uses this key. Shown beside everything it does.</span>
        </label>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium">What it may do</legend>
          <label className="flex items-start gap-2 text-[13px]">
            <input type="radio" name="access" value="read" className="mt-0.5 accent-blue" />
            <span>
              <span className="font-medium">Read only</span>
              <span className="block text-xs text-muted">Look at contacts, campaigns and reports.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-[13px]">
            <input type="radio" name="access" value="prepare" defaultChecked className="mt-0.5 accent-blue" />
            <span>
              <span className="font-medium">Read and prepare</span>
              <span className="block text-xs text-muted">Also add contacts, write campaigns and ask for a send. You approve every send.</span>
            </span>
          </label>
        </fieldset>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex gap-2">
          <button disabled={pending} className={primary}>{pending ? "Creating" : "Create key"}</button>
          <button type="button" onClick={onClose} className={quiet}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}

function RevokeDialog({ k, onClose }: { k: KeyRow; onClose: () => void }) {
  const [pending, start] = useTransition();
  return (
    <Dialog label="Revoke key" title={`Revoke ${k.name}?`} onClose={onClose}>
      <p className="text-[13px] text-muted">The agent using this key loses access at once. Sends it asked for and you have not approved go back to drafts. This cannot be undone.</p>
      <div className="flex gap-2">
        <button disabled={pending} onClick={() => start(async () => (await revokeKeyAction(k.id), onClose()))} className="inline-flex h-9 items-center rounded-lg bg-stamp px-3.5 text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-50">
          {pending ? "Revoking" : "Revoke key"}
        </button>
        <button type="button" onClick={onClose} className={quiet}>Keep it</button>
      </div>
    </Dialog>
  );
}

function ActivityDialog({ keys, onClose }: { keys: KeyRow[]; onClose: () => void }) {
  const [keyId, setKeyId] = useState("");
  const [rows, setRows] = useState<ActionRow[] | null>(null);
  useEffect(() => {
    let stale = false;
    setRows(null);
    listActionsAction(keyId || undefined).then((r) => !stale && setRows(r));
    return () => {
      stale = true;
    };
  }, [keyId]);
  return (
    <Dialog label="Agent activity" title="Agent activity" onClose={onClose} wide>
      <label className="flex items-center gap-2 text-[13px]">
        <span className="font-medium">Key</span>
        <select value={keyId} onChange={(e) => setKeyId(e.target.value)} className="h-9 rounded-lg border border-line bg-surface px-2 text-[13px]">
          <option value="">All keys</option>
          {keys.map((k) => (
            <option key={k.id} value={k.id}>{k.name}</option>
          ))}
        </select>
      </label>
      {rows === null ? (
        <p className="text-[13px] text-muted">Loading</p>
      ) : rows.length === 0 ? (
        <p className="text-[13px] text-muted">Nothing yet. Everything an agent does through a key shows up here for 90 days.</p>
      ) : (
        <div className="max-h-[60vh] overflow-y-auto rounded-xl border border-line">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 bg-mist text-left text-xs text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Key</th>
                <th className="px-3 py-2 font-medium">Action</th>
                <th className="px-3 py-2 font-medium">Details</th>
                <th className="px-3 py-2 font-medium">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="num whitespace-nowrap px-3 py-2 text-muted">{when(r.at)}</td>
                  <td className="px-3 py-2">{r.keyName}</td>
                  <td className="num px-3 py-2">{r.tool}</td>
                  <td className="max-w-[260px] truncate px-3 py-2 text-muted" title={r.summary}>{r.summary || "–"}</td>
                  <td className="px-3 py-2">{r.ok ? <Badge tone="leaf">Done</Badge> : <span className="text-stamp" title={r.error ?? ""}>Refused: {r.error}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}

/** Keys that let an AI agent work in Inboxmill over MCP. */
export function AgentAccessPanel({ keys, address, api }: { keys: KeyRow[]; address: string; api: string }) {
  const [dialog, setDialog] = useState<"create" | "activity" | null>(null);
  const [revoking, setRevoking] = useState<KeyRow | null>(null);
  return (
    <div className="px-5 pb-5 pt-2">
      <p className="text-[13px] text-muted">
        Let an AI agent or your own systems work in Inboxmill. A key can prepare campaigns; you approve every send. Agents connect to <span className="num break-all text-ink">{address}</span>
      </p>
      <p className="mt-1 text-[13px] text-muted">
        The same key works with the REST API at <span className="num break-all text-ink">{api}</span> (
        <a className="text-blue hover:underline" href={`${api}/openapi.json`} target="_blank" rel="noreferrer">
          list of endpoints
        </a>
        ).
      </p>
      {keys.length > 0 && (
        <table className="mt-4 w-full text-[13px]">
          <thead className="text-left text-xs text-muted">
            <tr>
              <th className="py-1.5 pr-3 font-medium">Name</th>
              <th className="py-1.5 pr-3 font-medium">May</th>
              <th className="py-1.5 pr-3 font-medium">Key</th>
              <th className="py-1.5 pr-3 font-medium">Created</th>
              <th className="py-1.5 pr-3 font-medium">Last used</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {keys.map((k) => (
              <tr key={k.id} className={k.revoked ? "text-muted" : ""}>
                <td className="py-2 pr-3 font-medium">{k.name}</td>
                <td className="py-2 pr-3">{accessLabel[k.access]}</td>
                <td className="num py-2 pr-3">{k.prefix}…</td>
                <td className="num py-2 pr-3">{when(k.createdAt)}</td>
                <td className="num py-2 pr-3">{k.lastUsedAt ? when(k.lastUsedAt) : "never"}</td>
                <td className="py-2 text-right">
                  {k.revoked ? (
                    <Badge tone="grey">Revoked</Badge>
                  ) : (
                    <button onClick={() => setRevoking(k)} className="font-semibold text-stamp hover:underline" aria-label={`Revoke ${k.name}`}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <button onClick={() => setDialog("create")} className={keys.length ? quiet : primary}>
          <KeyRound size={15} /> Create a key
        </button>
        {keys.length > 0 && (
          <button onClick={() => setDialog("activity")} className={quiet}>
            <ListChecks size={15} /> Activity
          </button>
        )}
      </div>
      {dialog === "create" && <CreateKeyDialog address={address} api={api} onClose={() => setDialog(null)} />}
      {dialog === "activity" && <ActivityDialog keys={keys} onClose={() => setDialog(null)} />}
      {revoking && <RevokeDialog k={revoking} onClose={() => setRevoking(null)} />}
    </div>
  );
}
