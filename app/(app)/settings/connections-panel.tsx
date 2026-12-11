"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui";
import type { ConnectorField } from "@/lib/connectors/types";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { connectAction, disconnectAction } from "./connection-actions";

export type ConnectionRow = { id: string; label: string; group: string; detail: string; panel: string | null; fields: ConnectorField[]; connected: boolean; config: Record<string, unknown>; error: string | null };

function ConnectionDialog({ row, onClose }: { row: ConnectionRow; onClose: () => void }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(row.fields.map((f) => [f.name, f.secret ? "" : String(row.config[f.name] ?? "")])));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const done = (r: { ok: true } | { error: string }) => {
    if ("error" in r) return setError(r.error);
    router.refresh();
    onClose();
  };
  return (
    <Dialog label={row.label} title={`Connect ${row.label}`} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => done(await connectAction(row.id, values)));
        }}
      >
        {row.fields.map((f) => (
          <label key={f.name} className="block text-[13px] font-medium">
            {f.label}
            <input
              type={f.secret ? "password" : "text"}
              className={`${field} num mt-1`}
              value={values[f.name]}
              onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
              placeholder={f.secret && row.connected ? "Leave empty to keep the saved one" : f.placeholder}
              autoComplete="off"
              required={!f.secret || !row.connected}
            />
            {f.help && <span className="mt-1 block text-xs font-normal text-muted">{f.help}</span>}
          </label>
        ))}
        <p className="text-xs text-muted">The key is stored encrypted and never shown again.</p>
        {error && (
          <p role="alert" className="text-[13px] text-stamp">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-between gap-2">
          {row.connected ? (
            <button
              type="button"
              className={quiet}
              disabled={pending}
              onClick={() => {
                if (confirm(`Disconnect ${row.label}? The saved key is deleted.`)) start(async () => done(await disconnectAction(row.id)));
              }}
            >
              Disconnect
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" className={quiet} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className={primary} disabled={pending}>
              {pending ? "Checking" : row.connected ? "Save" : "Connect"}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

export function ConnectionsPanel({ rows }: { rows: ConnectionRow[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const current = rows.find((r) => r.id === open);
  return (
    <div className="mt-2">
      {[...new Set(rows.map((r) => r.group))].map((group) => (
        <div key={group} className="border-t border-line first:border-t-0">
          <h3 className="px-5 pt-4 text-[13px] font-medium text-muted">{group}</h3>
          <ul className="grid gap-x-8 px-5 pb-3 sm:grid-cols-2">
            {rows
              .filter((r) => r.group === group)
              .map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div>
                    <p className="font-medium">{r.label}</p>
                    <p className={`text-xs ${r.error ? "text-stamp" : "text-muted"}`}>{r.error ?? r.detail}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {r.connected && <Badge tone={r.error ? "wheat" : "leaf"}>{r.error ? "Needs a look" : "Connected"}</Badge>}
                    {r.panel ? (
                      <a href={`#${r.panel}`} className={quiet}>
                        {r.connected ? "Change" : "Set up"}
                      </a>
                    ) : (
                      <button type="button" className={quiet} onClick={() => setOpen(r.id)} aria-label={`${r.connected ? "Change" : "Connect"} ${r.label}`}>
                        {r.connected ? "Change" : "Connect"}
                      </button>
                    )}
                  </div>
                </li>
              ))}
          </ul>
        </div>
      ))}
      {current && <ConnectionDialog key={current.id} row={current} onClose={() => setOpen(null)} />}
    </div>
  );
}
