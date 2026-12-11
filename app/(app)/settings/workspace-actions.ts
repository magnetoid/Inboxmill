"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { m } from "@/lib/i18n/translate";
import { requireUser } from "@/lib/session";
import { currentWorkspace } from "@/lib/workspace/context";
import { checkCustomDomain, createWorkspace, removeFailedWorkspace, setCustomDomain } from "@/lib/workspace/service";

type R<T = object> = ({ ok: true } & T) | { error: string };
const isId = (v: unknown): v is string => z.uuid().safeParse(v).success;
const ONLY_MAIN = m("Workspaces are made from the main workspace's settings.");

/** Makes a workspace. Only the owner and admins of the main workspace may. */
export async function createWorkspaceAction(name: string, slug: string): Promise<R<{ url: string }>> {
  const me = await requireUser("manage");
  if ((await currentWorkspace()).id) return { error: ONLY_MAIN };
  const r = await createWorkspace(me, { name: String(name ?? ""), slug: String(slug ?? "") });
  revalidatePath("/settings");
  if ("error" in r) return r;
  await recordAudit({ kind: "user", id: me.id }, "workspace.created", r.workspace.id!, `Made the workspace ${r.workspace.name} at ${r.workspace.baseUrl}`);
  return { ok: true, url: r.workspace.baseUrl };
}

export async function removeFailedWorkspaceAction(id: string): Promise<R> {
  await requireUser("manage");
  if ((await currentWorkspace()).id) return { error: ONLY_MAIN };
  if (!isId(id)) return { error: m("This workspace no longer exists.") };
  const r = await removeFailedWorkspace(id);
  revalidatePath("/settings");
  return r;
}

/** Sets or clears this workspace's own domain. */
export async function setDomainAction(domain: string): Promise<R> {
  const me = await requireUser("manage");
  const ws = await currentWorkspace();
  if (!ws.id) return { error: m("The main workspace's address is set where Inboxmill is installed (APP_URL).") };
  const r = await setCustomDomain(ws.id, String(domain ?? ""));
  if ("ok" in r) await recordAudit({ kind: "user", id: me.id }, "workspace.domain", ws.id, domain.trim() ? `Set the domain ${domain.trim().toLowerCase()}` : "Took the workspace's own domain away");
  revalidatePath("/settings");
  return r;
}

export async function checkDomainAction(): Promise<R<{ active: boolean; found: string[] }>> {
  await requireUser("manage");
  const ws = await currentWorkspace();
  if (!ws.id) return { error: m("The main workspace has no domain of its own to check.") };
  const r = await checkCustomDomain(ws.id);
  revalidatePath("/settings");
  return { ok: true, ...r };
}
