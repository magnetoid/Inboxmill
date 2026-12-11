"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui";
import { CopyBox, Dialog } from "../forms/forms-client";
import { field, primary, quiet } from "../forms/styles";
import {
  addWebhookAction,
  deleteWebhookAction,
  pingWebhookAction,
  redeliverAction,
  updateWebhookAction,
  webhookDeliveriesAction,
  webhookSecretAction,
  type DeliveryRow,
} from "./webhook-actions";

export type WebhookRow = { id: string; url: string; events: string[]; status: string; lastSuccessAt: string | null; lastFailureAt: string | null; lastError: string | null };
type EventChoice = { type: string; help: string };

const when = (iso: string) => new Date(iso).toLocaleString("en-IE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const deliveryTone = { delivered: "leaf", waiting: "wheat", sending: "wheat", failed: "stamp" } as const;
const deliveryLabel: Record<string, string> = { delivered: "Delivered", waiting: "Will try again", sending: "Sending", failed: "Given up" };

function health(w: WebhookRow) {
  if (w.status === "paused") return <Badge tone="grey">Paused</Badge>;
  const failing = w.lastFailureAt && (!w.lastSuccessAt || w.lastFailureAt > w.lastSuccessAt);
  if (failing) return <Badge tone="wheat">Failing</Badge>;
  return w.lastSuccessAt ? <Badge tone="leaf">Working</Badge> : <Badge tone="grey">Nothing sent yet</Badge>;
}

function EventPicker({ choices, value, onChange }: { choices: EventChoice[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1 text-[13px] font-medium">Events to send</legend>
      {choices.map((c) => (
        <label key={c.type} className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" className="mt-0.5" checked={value.includes(c.type)} onChange={(e) => onChange(e.target.checked ? [...value, c.type] : value.filter((v) => v !== c.type))} />
          <span>
            <span className="num font-medium">{c.type}</span>
            <span className="block text-muted">{c.help}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function SecretHelp({ secret }: { secret: string }) {
  return (
    <>
      <CopyBox label="Signing secret" text={secret} />
      <p className="text-[13px] text-muted">
        Every delivery carries an <span className="num text-ink">Inboxmill-Signature</span> header: <span className="num text-ink">t=time,v1=signature</span>. The signature is the HMAC-SHA256 of the time, a dot and
        the body, made with this secret. Check it before you trust a delivery.
      </p>
    </>
  );
}

function EditDialog({ row, choices, onClose }: { row: WebhookRow | null; choices: EventChoice[]; onClose: () => void }) {
  const router = useRouter();
  const [url, setUrl] = useState(row?.url ?? "");
  const [events, setEvents] = useState<string[]>(row?.events ?? []);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (secret)
    return (
      <Dialog label="Webhook added" title="Webhook added" onClose={onClose} wide>
        <SecretHelp secret={secret} />
        <button type="button" className={primary} onClick={onClose}>
          Done
        </button>
      </Dialog>
    );
  return (
    <Dialog label={row ? "Change webhook" : "Add a webhook"} title={row ? "Change webhook" : "Add a webhook"} onClose={onClose} wide>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          start(async () => {
            if (row) {
              const r = await updateWebhookAction(row.id, { url, events });
              if (!r.ok) return setError(r.error);
              router.refresh();
              onClose();
            } else {
              const r = await addWebhookAction(url, events);
              if (!r.ok) return setError(r.error);
              router.refresh();
              setSecret(r.secret);
            }
          });
        }}
      >
        <label className="block text-[13px] font-medium" htmlFor="webhook-url">
          Address
        </label>
        <input id="webhook-url" className={field} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/inboxmill" aria-describedby="webhook-url-help" />
        <p id="webhook-url-help" className="-mt-2 text-xs text-muted">
          Inboxmill posts JSON here. It must be on the public internet and start with https://
        </p>
        <EventPicker choices={choices} value={events} onChange={setEvents} />
        {error && <p className="text-[13px] text-stamp">{error}</p>}
        <div className="flex gap-2">
          <button type="submit" className={primary} disabled={pending || !url.trim() || !events.length}>
            {row ? "Save" : "Add webhook"}
          </button>
          <button type="button" className={quiet} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DetailsDialog({ row, onClose, onEdit }: { row: WebhookRow; onClose: () => void; onEdit: () => void }) {
  const router = useRouter();
  const [rows, setRows] = useState<DeliveryRow[] | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    let live = true;
    webhookDeliveriesAction(row.id).then((r) => live && setRows(r));
    return () => {
      live = false;
    };
  }, [row.id]);
  const act = (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) =>
    start(async () => {
      const r = await fn();
      setNote(r.ok ? done : (r.error ?? "That did not work."));
      setRows(await webhookDeliveriesAction(row.id));
      router.refresh();
    });
  return (
    <Dialog label="Webhook" title="Webhook" onClose={onClose} wide>
      <p className="num break-all text-[13px]">{row.url}</p>
      <p className="text-[13px] text-muted">Sends: {row.events.join(", ")}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={quiet} disabled={pending} onClick={() => act(() => pingWebhookAction(row.id), "A test event is on its way.")}>
          Send a test
        </button>
        <button type="button" className={quiet} onClick={onEdit}>
          Change
        </button>
        <button
          type="button"
          className={quiet}
          disabled={pending}
          onClick={() => act(() => updateWebhookAction(row.id, { status: row.status === "paused" ? "active" : "paused" }), row.status === "paused" ? "Started again." : "Paused. Events wait until you start it again.")}
        >
          {row.status === "paused" ? "Start again" : "Pause"}
        </button>
        <button type="button" className={quiet} disabled={pending} onClick={() => start(async () => { const r = await webhookSecretAction(row.id, false); if (r.ok) setSecret(r.secret); })}>
          Show secret
        </button>
        <button
          type="button"
          className={quiet}
          disabled={pending}
          onClick={() => {
            if (!confirm("Make a new secret? The old one stops working at once.")) return;
            start(async () => {
              const r = await webhookSecretAction(row.id, true);
              if (r.ok) setSecret(r.secret);
            });
          }}
        >
          New secret
        </button>
        <button
          type="button"
          className={`${quiet} text-stamp`}
          disabled={pending}
          onClick={() => {
            if (!confirm("Remove this webhook? Events waiting for it are dropped.")) return;
            start(async () => {
              await deleteWebhookAction(row.id);
              router.refresh();
              onClose();
            });
          }}
        >
          Remove
        </button>
      </div>
      {note && <p className="text-[13px]">{note}</p>}
      {secret && <SecretHelp secret={secret} />}
      {row.lastError && <p className="text-[13px] text-stamp">Last error: {row.lastError}</p>}
      <div>
        <p className="mb-1 text-[13px] font-semibold">Latest deliveries</p>
        {rows?.length ? (
          <table className="w-full text-[13px]">
            <tbody className="divide-y divide-line">
              {rows.map((d) => (
                <tr key={d.id}>
                  <td className="num py-1.5 pr-3">{d.event}</td>
                  <td className="py-1.5 pr-3">
                    <Badge tone={deliveryTone[d.status as keyof typeof deliveryTone] ?? "grey"}>{deliveryLabel[d.status] ?? d.status}</Badge>
                  </td>
                  <td className="py-1.5 pr-3 text-muted">
                    {d.responseStatus ? `Answered ${d.responseStatus}` : (d.error ?? "")}
                    {d.next ? `, next try ${when(d.next)}` : ""}
                  </td>
                  <td className="num py-1.5 pr-3 text-muted">{when(d.at)}</td>
                  <td className="py-1.5 text-right">
                    {d.status === "failed" && (
                      <button type="button" className="text-blue hover:underline" disabled={pending} onClick={() => act(() => redeliverAction(d.id), "Sending it again.")}>
                        Send again
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-[13px] text-muted">{rows ? "Nothing sent yet." : "Loading…"}</p>
        )}
      </div>
    </Dialog>
  );
}

export function WebhooksPanel({ rows, choices }: { rows: WebhookRow[]; choices: EventChoice[] }) {
  // Keep only the id, so an open dialog shows the row as it is after each change.
  const [dialog, setDialog] = useState<{ kind: "add" } | { kind: "edit" | "details"; id: string } | null>(null);
  const open = dialog && dialog.kind !== "add" ? rows.find((w) => w.id === dialog.id) : undefined;
  return (
    <div className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[60ch] text-[13.5px] text-muted">Tell your other systems when someone subscribes, unsubscribes or bounces, a form is filled in, or a campaign finishes. Each event is signed and tried again for about two days.</p>
        <button type="button" className={quiet} onClick={() => setDialog({ kind: "add" })}>
          Add a webhook
        </button>
      </div>
      {rows.length > 0 && (
        <ul className="mt-4 divide-y divide-line rounded-xl border border-line">
          {rows.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]">
              <div className="min-w-0">
                <p className="num truncate font-medium">{w.url}</p>
                <p className="text-xs text-muted">{w.events.length === 1 ? w.events[0] : `${w.events.length} events`}</p>
              </div>
              <div className="flex items-center gap-3">
                {health(w)}
                <button type="button" className="text-blue hover:underline" onClick={() => setDialog({ kind: "details", id: w.id })} aria-label={`Open webhook ${w.url}`}>
                  Open
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {dialog?.kind === "add" && <EditDialog row={null} choices={choices} onClose={() => setDialog(null)} />}
      {dialog?.kind === "edit" && open && <EditDialog row={open} choices={choices} onClose={() => setDialog(null)} />}
      {dialog?.kind === "details" && open && <DetailsDialog key={open.id} row={open} onClose={() => setDialog(null)} onEdit={() => setDialog({ kind: "edit", id: open.id })} />}
    </div>
  );
}
