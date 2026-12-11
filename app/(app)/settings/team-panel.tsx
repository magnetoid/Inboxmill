"use client";

import { useState, useTransition } from "react";
import { UserPlus } from "lucide-react";
import { Badge } from "@/components/ui";
import { CopyBox, Dialog } from "../forms/forms-client";
import { GIVABLE, ROLE_HINT, ROLE_LABEL, type Role } from "@/lib/roles";
import { inviteAction, removeMemberAction, revokeInvitationAction, setRoleAction } from "./team-actions";

export type MemberRow = { id: string; name: string; email: string; role: Role; you: boolean };
export type InvitationRow = { id: string; email: string; role: Role; expiresAt: string; invitedBy: string | null };

const field = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
const quiet = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";
const primary = "inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50";
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IE", { day: "numeric", month: "short" });
const TONE: Record<Role, "blue" | "leaf" | "wheat" | "grey"> = { owner: "blue", admin: "leaf", editor: "wheat", viewer: "grey" };

function InviteDialog({ onClose }: { onClose: () => void }) {
  const [done, setDone] = useState<{ link: string; emailed: boolean; email: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (done)
    return (
      <Dialog label="Invitation made" title="Invitation made" onClose={onClose}>
        <p className="text-[13px] text-muted">
          {done.emailed ? `We emailed ${done.email} a link.` : `No email went out, because no mail provider is connected or it refused. Send ${done.email} this link yourself.`} The link works for 7 days and only once.
        </p>
        <CopyBox label="Invitation link" text={done.link} />
        <button type="button" onClick={onClose} className={primary}>Done</button>
      </Dialog>
    );
  return (
    <Dialog label="Invite someone" title="Invite someone" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const email = String(data.get("email") ?? "");
          start(async () => {
            const r = await inviteAction(email, String(data.get("role") ?? ""));
            if ("error" in r) setError(r.error);
            else setDone({ link: r.link, emailed: r.emailed, email: email.trim().toLowerCase() });
          });
        }}
      >
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">Email</span>
          <input name="email" type="email" autoFocus placeholder="name@example.com" className={field} />
        </label>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium">Role</legend>
          {GIVABLE.map((r) => (
            <label key={r} className="flex items-start gap-2 text-[13px]">
              <input type="radio" name="role" value={r} defaultChecked={r === "editor"} className="mt-0.5 accent-blue" />
              <span>
                <span className="font-medium">{ROLE_LABEL[r]}</span>
                <span className="block text-xs text-muted">{ROLE_HINT[r]}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex gap-2">
          <button disabled={pending} className={primary}>{pending ? "Inviting" : "Invite"}</button>
          <button type="button" onClick={onClose} className={quiet}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}

function MemberDialog({ m, onClose }: { m: MemberRow; onClose: () => void }) {
  const [role, setRole] = useState<Role>(m.role);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pending, start] = useTransition();
  const run = (f: () => Promise<{ ok: true } | { error: string }>) =>
    start(async () => {
      const r = await f();
      if ("error" in r) setError(r.error);
      else onClose();
    });
  return (
    <Dialog label={`Change ${m.name}`} title={m.name} onClose={onClose}>
      <p className="text-[13px] text-muted">{m.email}</p>
      {confirmRemove ? (
        <>
          <p className="text-[13px]">{m.name} loses access at once and is signed out. What they made stays. To let them back, invite them again.</p>
          {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
          <div className="flex gap-2">
            <button disabled={pending} onClick={() => run(() => removeMemberAction(m.id))} className="inline-flex h-9 items-center rounded-lg bg-stamp px-3.5 text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-50">
              {pending ? "Removing" : `Remove ${m.name}`}
            </button>
            <button type="button" onClick={() => setConfirmRemove(false)} className={quiet}>Keep them</button>
          </div>
        </>
      ) : (
        <>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-[13px] font-medium">Role</legend>
            {GIVABLE.map((r) => (
              <label key={r} className="flex items-start gap-2 text-[13px]">
                <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} className="mt-0.5 accent-blue" />
                <span>
                  <span className="font-medium">{ROLE_LABEL[r]}</span>
                  <span className="block text-xs text-muted">{ROLE_HINT[r]}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button disabled={pending || role === m.role} onClick={() => run(() => setRoleAction(m.id, role))} className={primary}>{pending ? "Saving" : "Save role"}</button>
            <button type="button" onClick={onClose} className={quiet}>Cancel</button>
            <button type="button" onClick={() => setConfirmRemove(true)} className={`${quiet} ml-auto text-stamp`}>Remove from team</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

export function TeamPanel({ members, invitations, canManage }: { members: MemberRow[]; invitations: InvitationRow[]; canManage: boolean }) {
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<MemberRow | null>(null);
  const [pending, start] = useTransition();
  return (
    <div>
      <ul className="divide-y divide-line">
        {members.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-medium">{m.name}{m.you && <span className="text-muted"> (you)</span>}</p>
              <p className="truncate text-xs text-muted">{m.email}</p>
            </div>
            <Badge tone={TONE[m.role]}>{ROLE_LABEL[m.role]}</Badge>
            {canManage && !m.you && m.role !== "owner" && (
              <button type="button" onClick={() => setEditing(m)} className={quiet} aria-label={`Change ${m.name}`}>Change</button>
            )}
          </li>
        ))}
        {invitations.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-medium">{i.email}</p>
              <p className="truncate text-xs text-muted">Invited{i.invitedBy ? ` by ${i.invitedBy}` : ""}, until {day(i.expiresAt)}</p>
            </div>
            <Badge tone="grey">{ROLE_LABEL[i.role]}, invited</Badge>
            {canManage && (
              <button type="button" disabled={pending} onClick={() => start(() => revokeInvitationAction(i.id))} className={quiet}>Withdraw</button>
            )}
          </li>
        ))}
      </ul>
      {canManage && (
        <div className="border-t border-line p-5">
          <button type="button" onClick={() => setInviting(true)} className={primary}><UserPlus size={14} /> Invite someone</button>
        </div>
      )}
      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
      {editing && <MemberDialog m={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
