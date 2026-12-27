"use client";

import { useState, useTransition } from "react";
import { UserPlus } from "lucide-react";
import { Badge } from "@/components/ui";
import { CopyBox, Dialog } from "../forms/forms-client";
import { useFormat, useT } from "@/components/i18n";
import { GIVABLE, ROLE_HINT, ROLE_LABEL, type Role } from "@/lib/roles";
import { inviteAction, removeMemberAction, revokeInvitationAction, setRoleAction } from "./team-actions";

export type MemberRow = { id: string; name: string; email: string; role: Role; you: boolean };
export type InvitationRow = { id: string; email: string; role: Role; expiresAt: string; invitedBy: string | null };

const field = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
const quiet = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";
const primary = "inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50";
const TONE: Record<Role, "blue" | "leaf" | "wheat" | "grey"> = { owner: "blue", admin: "leaf", editor: "wheat", viewer: "grey" };

function InviteDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [done, setDone] = useState<{ link: string; emailed: boolean; email: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (done)
    return (
      <Dialog label={t("Invitation made")} title={t("Invitation made")} onClose={onClose}>
        <p className="text-[13px] text-muted">
          {done.emailed
            ? t("We emailed {email} a link. The link works for 7 days and only once.", { email: done.email })
            : t("No email went out, because no mail provider is connected or it refused. Send {email} this link yourself. The link works for 7 days and only once.", { email: done.email })}
        </p>
        <CopyBox label={t("Invitation link")} text={done.link} />
        <button type="button" onClick={onClose} className={primary}>{t("Done")}</button>
      </Dialog>
    );
  return (
    <Dialog label={t("Invite someone")} title={t("Invite someone")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const email = String(data.get("email") ?? "");
          start(async () => {
            const r = await inviteAction(email, String(data.get("role") ?? ""));
            if ("error" in r) setError(t(r.error));
            else setDone({ link: r.link, emailed: r.emailed, email: email.trim().toLowerCase() });
          });
        }}
      >
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">{t("Email")}</span>
          <input name="email" type="email" autoFocus placeholder={t("name@example.com")} className={field} />
        </label>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium">{t("Role")}</legend>
          {GIVABLE.map((r) => (
            <label key={r} className="flex items-start gap-2 text-[13px]">
              <input type="radio" name="role" value={r} defaultChecked={r === "editor"} className="mt-0.5 accent-blue" />
              <span>
                <span className="font-medium">{t(ROLE_LABEL[r])}</span>
                <span className="block text-xs text-muted">{t(ROLE_HINT[r])}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex gap-2">
          <button disabled={pending} className={primary}>{pending ? t("Inviting") : t("Invite")}</button>
          <button type="button" onClick={onClose} className={quiet}>{t("Cancel")}</button>
        </div>
      </form>
    </Dialog>
  );
}

function MemberDialog({ m, onClose }: { m: MemberRow; onClose: () => void }) {
  const t = useT();
  const [role, setRole] = useState<Role>(m.role);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pending, start] = useTransition();
  const run = (f: () => Promise<{ ok: true } | { error: string }>) =>
    start(async () => {
      const r = await f();
      if ("error" in r) setError(t(r.error));
      else onClose();
    });
  return (
    <Dialog label={t("Change {name}", { name: m.name })} title={m.name} onClose={onClose} unsaved={role !== m.role}>
      <p className="text-[13px] text-muted">{m.email}</p>
      {confirmRemove ? (
        <>
          <p className="text-[13px]">{t("{name} loses access at once and is signed out. What they made stays. To let them back, invite them again.", { name: m.name })}</p>
          {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
          <div className="flex gap-2">
            <button disabled={pending} onClick={() => run(() => removeMemberAction(m.id))} className="inline-flex h-9 items-center rounded-lg bg-stamp px-3.5 text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-50">
              {pending ? t("Removing") : t("Remove {name}", { name: m.name })}
            </button>
            <button type="button" onClick={() => setConfirmRemove(false)} className={quiet}>{t("Keep them")}</button>
          </div>
        </>
      ) : (
        <>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-[13px] font-medium">{t("Role")}</legend>
            {GIVABLE.map((r) => (
              <label key={r} className="flex items-start gap-2 text-[13px]">
                <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} className="mt-0.5 accent-blue" />
                <span>
                  <span className="font-medium">{t(ROLE_LABEL[r])}</span>
                  <span className="block text-xs text-muted">{t(ROLE_HINT[r])}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button disabled={pending || role === m.role} onClick={() => run(() => setRoleAction(m.id, role))} className={primary}>{pending ? t("Saving") : t("Save role")}</button>
            <button type="button" onClick={onClose} className={quiet}>{t("Cancel")}</button>
            <button type="button" onClick={() => setConfirmRemove(true)} className={`${quiet} ml-auto text-stamp`}>{t("Remove from team")}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

export function TeamPanel({ members, invitations, canManage }: { members: MemberRow[]; invitations: InvitationRow[]; canManage: boolean }) {
  const t = useT();
  const f = useFormat();
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<MemberRow | null>(null);
  const [pending, start] = useTransition();
  return (
    <div>
      <ul className="divide-y divide-line">
        {members.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-medium">{m.name}{m.you && <span className="text-muted"> {t("(you)")}</span>}</p>
              <p className="truncate text-xs text-muted">{m.email}</p>
            </div>
            <Badge tone={TONE[m.role]}>{t(ROLE_LABEL[m.role])}</Badge>
            {canManage && !m.you && m.role !== "owner" && (
              <button type="button" onClick={() => setEditing(m)} className={quiet} aria-label={t("Change {name}", { name: m.name })}>{t("Change")}</button>
            )}
          </li>
        ))}
        {invitations.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-medium">{i.email}</p>
              <p className="truncate text-xs text-muted">
                {i.invitedBy
                  ? t("Invited by {name}, until {date}", { name: i.invitedBy, date: f.date(i.expiresAt, { day: "numeric", month: "short" }) })
                  : t("Invited, until {date}", { date: f.date(i.expiresAt, { day: "numeric", month: "short" }) })}
              </p>
            </div>
            <Badge tone="grey">{t("{role}, invited", { role: t(ROLE_LABEL[i.role]) })}</Badge>
            {canManage && (
              <button type="button" disabled={pending} onClick={() => start(() => revokeInvitationAction(i.id))} className={quiet}>{t("Withdraw")}</button>
            )}
          </li>
        ))}
      </ul>
      {canManage && (
        <div className="border-t border-line p-5">
          <button type="button" onClick={() => setInviting(true)} className={primary}><UserPlus size={14} /> {t("Invite someone")}</button>
        </div>
      )}
      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
      {editing && <MemberDialog m={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
