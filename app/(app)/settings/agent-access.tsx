"use client";

import { useEffect, useState, useTransition } from "react";
import { Copy, KeyRound, ListChecks, X } from "lucide-react";
import { Badge } from "@/components/ui";
import { createKeyAction, listActionsAction, revokeKeyAction, type ActionRow } from "./agent-actions";
import { useFormat, useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";

export type KeyRow = { id: string; name: string; prefix: string; access: "read" | "prepare"; createdAt: string; lastUsedAt: string | null; revoked: boolean };

const field = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
const quiet = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";
const primary = "inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50";
const accessLabel = { read: m("Read only"), prepare: m("Read and prepare") } as const;

function Dialog({ label, title, onClose, wide, children }: { label: string; title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }) {
  const t = useT();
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
          <button type="button" aria-label={t("Close")} onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-mist">
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function CreateKeyDialog({ address, api, onClose }: { address: string; api: string; onClose: () => void }) {
  const t = useT();
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();

  if (secret)
    return (
      <Dialog label={t("New agent key")} title={t("Your new key")} onClose={onClose}>
        <p className="text-[13px] font-medium text-stamp">{t("Copy it now. You will not see this key again.")}</p>
        <div className="flex gap-2">
          <input readOnly aria-label={t("Key")} value={secret} onFocus={(e) => e.currentTarget.select()} className={`${field} num`} />
          <button
            type="button"
            className={quiet}
            onClick={() => navigator.clipboard.writeText(secret).then(() => setCopied(true), () => setCopied(false))}
          >
            <Copy size={14} /> {copied ? t("Copied") : t("Copy")}
          </button>
        </div>
        <p className="text-[13px] text-muted">
          {t("Give the agent this address and the key as a bearer token:")}
          <span className="num mt-1 block break-all text-ink">{address}</span>
        </p>
        <p className="text-[13px] text-muted">
          {t.rich("Or use it with the REST API, as <code>Authorization: Bearer …</code>:", { code: (c) => <span className="num text-ink">{c}</span> })}
          <span className="num mt-1 block break-all text-ink">{api}</span>
        </p>
        <button type="button" onClick={onClose} className={primary}>
          {t("Done")}
        </button>
      </Dialog>
    );

  return (
    <Dialog label={t("Create an agent key")} title={t("Create a key")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          start(async () => {
            const r = await createKeyAction({ name: String(data.get("name") ?? ""), access: String(data.get("access") ?? "") });
            if ("error" in r) setError(t(r.error));
            else setSecret(r.secret);
          });
        }}
      >
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">{t("Name")}</span>
          <input name="name" autoFocus placeholder="Janus" className={field} />
          <span className="mt-1 block text-xs text-muted">{t("Which agent uses this key. Shown beside everything it does.")}</span>
        </label>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium">{t("What it may do")}</legend>
          <label className="flex items-start gap-2 text-[13px]">
            <input type="radio" name="access" value="read" className="mt-0.5 accent-blue" />
            <span>
              <span className="font-medium">{t(accessLabel.read)}</span>
              <span className="block text-xs text-muted">{t("Look at contacts, campaigns and reports.")}</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-[13px]">
            <input type="radio" name="access" value="prepare" defaultChecked className="mt-0.5 accent-blue" />
            <span>
              <span className="font-medium">{t(accessLabel.prepare)}</span>
              <span className="block text-xs text-muted">{t("Also add contacts, write campaigns and ask for a send. You approve every send.")}</span>
            </span>
          </label>
        </fieldset>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex gap-2">
          <button disabled={pending} className={primary}>{pending ? t("Creating") : t("Create key")}</button>
          <button type="button" onClick={onClose} className={quiet}>{t("Cancel")}</button>
        </div>
      </form>
    </Dialog>
  );
}

function RevokeDialog({ k, onClose }: { k: KeyRow; onClose: () => void }) {
  const t = useT();
  const [pending, start] = useTransition();
  return (
    <Dialog label={t("Revoke key")} title={t("Revoke {name}?", { name: k.name })} onClose={onClose}>
      <p className="text-[13px] text-muted">{t("The agent using this key loses access at once. Sends it asked for and you have not approved go back to drafts. This cannot be undone.")}</p>
      <div className="flex gap-2">
        <button disabled={pending} onClick={() => start(async () => (await revokeKeyAction(k.id), onClose()))} className="inline-flex h-9 items-center rounded-lg bg-stamp px-3.5 text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-50">
          {pending ? t("Revoking") : t("Revoke key")}
        </button>
        <button type="button" onClick={onClose} className={quiet}>{t("Keep it")}</button>
      </div>
    </Dialog>
  );
}

function ActivityDialog({ keys, onClose }: { keys: KeyRow[]; onClose: () => void }) {
  const t = useT();
  const f = useFormat();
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
    <Dialog label={t("Agent activity")} title={t("Agent activity")} onClose={onClose} wide>
      <label className="flex items-center gap-2 text-[13px]">
        <span className="font-medium">{t("Key")}</span>
        <select value={keyId} onChange={(e) => setKeyId(e.target.value)} className="h-9 rounded-lg border border-line bg-surface px-2 text-[13px]">
          <option value="">{t("All keys")}</option>
          {keys.map((k) => (
            <option key={k.id} value={k.id}>{k.name}</option>
          ))}
        </select>
      </label>
      {rows === null ? (
        <p className="text-[13px] text-muted">{t("Loading")}</p>
      ) : rows.length === 0 ? (
        <p className="text-[13px] text-muted">{t("Nothing yet. Everything an agent does through a key shows up here for 90 days.")}</p>
      ) : (
        <div className="max-h-[60vh] overflow-y-auto rounded-xl border border-line">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 bg-mist text-left text-xs text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">{t("When")}</th>
                <th className="px-3 py-2 font-medium">{t("Key")}</th>
                <th className="px-3 py-2 font-medium">{t("Action")}</th>
                <th className="px-3 py-2 font-medium">{t("Details")}</th>
                <th className="px-3 py-2 font-medium">{t("Result")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="num whitespace-nowrap px-3 py-2 text-muted">{f.dateTime(r.at)}</td>
                  <td className="px-3 py-2">{r.keyName}</td>
                  <td className="num px-3 py-2">{r.tool}</td>
                  <td className="max-w-[260px] truncate px-3 py-2 text-muted" title={r.summary}>{r.summary || "–"}</td>
                  <td className="px-3 py-2">{r.ok ? <Badge tone="leaf">{t("Done")}</Badge> : <span className="text-stamp" title={r.error ?? ""}>{t("Refused: {error}", { error: r.error ?? "" })}</span>}</td>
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
  const t = useT();
  const f = useFormat();
  const [dialog, setDialog] = useState<"create" | "activity" | null>(null);
  const [revoking, setRevoking] = useState<KeyRow | null>(null);
  return (
    <div className="px-5 pb-5 pt-2">
      <p className="text-[13px] text-muted">
        {t.rich("Let an AI agent or your own systems work in Inboxmill. A key can prepare campaigns; you approve every send. Agents connect to <code>{address}</code>", {
          address,
          code: (c) => <span className="num break-all text-ink">{c}</span>,
        })}
      </p>
      <p className="mt-1 text-[13px] text-muted">
        {t.rich("The same key works with the REST API at <code>{api}</code> (<a>list of endpoints</a>).", {
          api,
          code: (c) => <span className="num break-all text-ink">{c}</span>,
          a: (c) => (
            <a className="text-blue hover:underline" href={`${api}/openapi.json`} target="_blank" rel="noreferrer">
              {c}
            </a>
          ),
        })}
      </p>
      {keys.length > 0 && (
        <table className="mt-4 w-full text-[13px]">
          <thead className="text-left text-xs text-muted">
            <tr>
              <th className="py-1.5 pr-3 font-medium">{t("Name")}</th>
              <th className="py-1.5 pr-3 font-medium">{t("May")}</th>
              <th className="py-1.5 pr-3 font-medium">{t("Key")}</th>
              <th className="py-1.5 pr-3 font-medium">{t("Created")}</th>
              <th className="py-1.5 pr-3 font-medium">{t("Last used")}</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {keys.map((k) => (
              <tr key={k.id} className={k.revoked ? "text-muted" : ""}>
                <td className="py-2 pr-3 font-medium">{k.name}</td>
                <td className="py-2 pr-3">{t(accessLabel[k.access])}</td>
                <td className="num py-2 pr-3">{k.prefix}…</td>
                <td className="num py-2 pr-3">{f.dateTime(k.createdAt)}</td>
                <td className="num py-2 pr-3">{k.lastUsedAt ? f.dateTime(k.lastUsedAt) : t("never")}</td>
                <td className="py-2 text-right">
                  {k.revoked ? (
                    <Badge tone="grey">{t("Revoked")}</Badge>
                  ) : (
                    <button onClick={() => setRevoking(k)} className="font-semibold text-stamp hover:underline" aria-label={t("Revoke {name}", { name: k.name })}>
                      {t("Revoke")}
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
          <KeyRound size={15} /> {t("Create a key")}
        </button>
        {keys.length > 0 && (
          <button onClick={() => setDialog("activity")} className={quiet}>
            <ListChecks size={15} /> {t("Activity")}
          </button>
        )}
      </div>
      {dialog === "create" && <CreateKeyDialog address={address} api={api} onClose={() => setDialog(null)} />}
      {dialog === "activity" && <ActivityDialog keys={keys} onClose={() => setDialog(null)} />}
      {revoking && <RevokeDialog k={revoking} onClose={() => setRevoking(null)} />}
    </div>
  );
}
