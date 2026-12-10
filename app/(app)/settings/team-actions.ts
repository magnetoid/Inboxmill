"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/session";
import { invite, removeMember, revokeInvitation, setRole } from "@/lib/team";

type R<T = object> = ({ ok: true } & T) | { error: string };
const isId = (v: unknown): v is string => z.uuid().safeParse(v).success;

export async function inviteAction(email: string, role: string): Promise<R<{ link: string; emailed: boolean }>> {
  const me = await requireUser("manage");
  const r = await invite(me, { email: String(email ?? ""), role: String(role ?? "") });
  revalidatePath("/settings");
  return r;
}

export async function revokeInvitationAction(id: string): Promise<void> {
  const me = await requireUser("manage");
  if (isId(id)) await revokeInvitation(me, id);
  revalidatePath("/settings");
}

export async function setRoleAction(memberId: string, role: string): Promise<R> {
  const me = await requireUser("manage");
  const r = await setRole(me, String(memberId ?? ""), String(role ?? ""));
  revalidatePath("/settings");
  return r;
}

export async function removeMemberAction(memberId: string): Promise<R> {
  const me = await requireUser("manage");
  const r = await removeMember(me, String(memberId ?? ""));
  revalidatePath("/settings");
  return r;
}
