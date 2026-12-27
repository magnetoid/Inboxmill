"use client";

import { useState, useTransition } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui";
import { CopyBox, Dialog } from "../forms/forms-client";
import { useT } from "@/components/i18n";
import { checkDomainAction, createWorkspaceAction, removeFailedWorkspaceAction, setDomainAction } from "./workspace-actions";

export type WorkspaceRowView = { id: string; name: string; url: string; status: string; error: string | null; domain: string | null; domainStatus: string };

const field = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
const quiet = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";
const primary = "inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50";
const toSlug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

function NewWorkspaceDialog({ host, onClose }: { host: string; onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const address = slug || toSlug(name);
  if (made)
    return (
      <Dialog label={t("Workspace made")} title={t("Workspace made")} onClose={onClose}>
        <p className="text-[13px] text-muted">{t("It is empty and ready. You are its owner. Sign in there with this same account.")}</p>
        <CopyBox label={t("Its address")} text={made} />
        <div className="flex gap-2">
          <a href={made} className={primary}>{t("Open it")}</a>
          <button type="button" onClick={onClose} className={quiet}>{t("Done")}</button>
        </div>
      </Dialog>
    );
  return (
    <Dialog label={t("New workspace")} title={t("New workspace")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          start(async () => {
            const r = await createWorkspaceAction(name, address);
            if ("error" in r) setError(t(r.error));
            else setMade(r.url);
          });
        }}
      >
        <p className="text-[13px] text-muted">{t("A workspace has its own contacts, campaigns, connections and team, and its own address. Making one takes a few seconds.")}</p>
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">{t("Name")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder={t("Weekly notes")} className={field} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">{t("Address")}</span>
          <span className="flex items-center gap-1.5">
            <input
              value={touched ? slug : address}
              onChange={(e) => {
                setTouched(true);
                setSlug(e.target.value.toLowerCase());
              }}
              placeholder={t("weekly-notes")}
              className={field}
              aria-describedby="ws-host"
            />
            <span id="ws-host" className="shrink-0 text-[13px] text-muted">.{host}</span>
          </span>
          <span className="mt-1 block text-xs text-muted">{t("Lowercase letters, digits and dashes. It cannot be changed later; a domain of your own can be added.")}</span>
        </label>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex gap-2">
          <button disabled={pending} className={primary}>{pending ? t("Making it") : t("Make workspace")}</button>
          <button type="button" onClick={onClose} className={quiet}>{t("Cancel")}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** In the main workspace: every workspace of this install, and a way to make one. */
export function WorkspacesPanel({ rows, host }: { rows: WorkspaceRowView[]; host: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <div>
      {rows.length === 0 ? (
        <p className="px-5 py-4 text-[13px] text-muted">{t("Only the main workspace so far. Make one per newsletter or brand to keep their audiences, campaigns and team apart, each at its own address.")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((w) => (
            <li key={w.id} className="flex items-center gap-3 px-5 py-3 text-[13px]">
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{w.name}</span>
                {w.status === "ready" ? (
                  <a href={w.url} className="block truncate text-xs text-blue hover:underline">{w.url}</a>
                ) : (
                  <span className="block truncate text-xs text-stamp">{w.error ?? t("Not finished.")}</span>
                )}
                {w.status === "ready" && w.error && <span className="mt-1 block break-words text-xs text-stamp">{t("The last update of its database failed, so some screens and sends may not work. Restart Inboxmill to try again. The reason: {error}", { error: w.error })}</span>}
              </span>
              {w.status === "ready" && w.error ? <Badge tone="stamp">{t("Not up to date")}</Badge> : w.status === "ready" ? <Badge tone="leaf">{t("Ready")}</Badge> : w.status === "failed" ? <Badge tone="stamp">{t("Failed")}</Badge> : <Badge tone="wheat">{t("Being made")}</Badge>}
              {w.status === "failed" && (
                <button type="button" disabled={pending} onClick={() => start(async () => void (await removeFailedWorkspaceAction(w.id)))} className={quiet}>
                  {t("Remove")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="border-t border-line px-5 py-3">
        <button type="button" onClick={() => setOpen(true)} className={quiet}>
          <Plus size={15} /> {t("New workspace")}
        </button>
      </div>
      {open && <NewWorkspaceDialog host={host} onClose={() => setOpen(false)} />}
    </div>
  );
}

function DomainDialog({ current, target, onClose }: { current: string | null; target: string; onClose: () => void }) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog label={t("Your own domain")} title={t("Your own domain")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const domain = String(new FormData(e.currentTarget).get("domain") ?? "");
          start(async () => {
            const r = await setDomainAction(domain);
            if ("error" in r) setError(t(r.error));
            else onClose();
          });
        }}
      >
        <p className="text-[13px] text-muted">
          {t.rich("Links in this workspace's emails, forms and pages can use a domain of yours, such as mail.yourshop.com. Add a CNAME record for it pointing to <b>{target}</b>; links switch over once Inboxmill sees it. Leave the field empty to stop using one.", { target, b: (c) => <strong>{c}</strong> })}
        </p>
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">{t("Domain")}</span>
          <input name="domain" defaultValue={current ?? ""} autoFocus placeholder={t("mail.yourshop.com")} className={field} />
        </label>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex gap-2">
          <button disabled={pending} className={primary}>{pending ? t("Saving") : t("Save")}</button>
          <button type="button" onClick={onClose} className={quiet}>{t("Cancel")}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** In a workspace other than the main one: where its links point, and its own domain. */
export function AddressPanel({ url, subdomainUrl, domain, domainStatus, target, canManage }: { url: string; subdomainUrl: string; domain: string | null; domainStatus: string; target: string; canManage: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="space-y-3 px-5 py-4 text-[13px]">
      <CopyBox label={t("Links use")} text={url} />
      {domain && domainStatus !== "active" && (
        <p role="status" className="rounded-lg bg-wheat-soft px-3 py-2">
          {t.rich("{domain} does not point here yet. Add a CNAME record for it with the value <b>{target}</b>. Until then, links use {url}.", { domain, target, url: subdomainUrl, b: (c) => <strong>{c}</strong> })}
        </p>
      )}
      {domain && domainStatus === "active" && (
        <p className="text-muted">
          {t("{url} keeps working too, so links sent before the switch still open. The connections you set up before the switch (mail reports, shop and Twilio) keep using it.", { url: subdomainUrl })}
        </p>
      )}
      {note && <p role="status" className="text-muted">{note}</p>}
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setOpen(true)} className={quiet}>{domain ? t("Change domain") : t("Use your own domain")}</button>
          {domain && domainStatus !== "active" && (
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await checkDomainAction();
                  setNote(
                    "error" in r
                      ? t(r.error)
                      : r.active
                        ? t("{domain} works. Links now use it.", { domain })
                        : r.found.length
                          ? t("{domain} points to {found}, not {target}.", { domain, found: r.found.join(", "), target })
                          : t("No CNAME record found for {domain} yet. DNS changes can take a while.", { domain }),
                  );
                })
              }
              className={quiet}
            >
              {pending ? t("Checking") : t("Check now")}
            </button>
          )}
        </div>
      )}
      {open && <DomainDialog current={domain} target={target} onClose={() => setOpen(false)} />}
    </div>
  );
}
