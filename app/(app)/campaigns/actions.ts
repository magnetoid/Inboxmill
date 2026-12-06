"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireOwner } from "@/lib/session";
import { createCampaign, deleteCampaign, duplicateCampaign, sendTest, updateCampaign, campaignHtml } from "@/lib/campaigns/service";
import { parseBlocks, type Block } from "@/lib/email/blocks";
import { applyMerge } from "@/lib/email/merge";

const msg = (e: unknown) =>
  e instanceof z.ZodError ? (e.issues[0]?.message ?? "Check the content.") : e instanceof Error ? e.message : "Something went wrong.";

export async function newCampaignAction(name: string): Promise<{ id: string } | { error: string }> {
  await requireOwner();
  if (!name.trim()) return { error: "Give the campaign a name." };
  const c = await createCampaign(name);
  revalidatePath("/campaigns");
  return { id: c.id };
}

export type DraftPatch = { name?: string; subject?: string; previewText?: string; mode?: "blocks" | "html"; blocks?: Block[]; html?: string; filter?: unknown };

export async function saveDraftAction(id: string, patch: DraftPatch): Promise<{ ok: true } | { error: string }> {
  await requireOwner();
  try {
    await updateCampaign(id, patch as never);
    return { ok: true };
  } catch (e) {
    return { error: msg(e) };
  }
}

export async function sendTestAction(id: string): Promise<{ ok: string } | { error: string }> {
  const owner = await requireOwner();
  try {
    const r = await sendTest(id, owner.email);
    return r.ok ? { ok: `Test sent to ${owner.email}.` } : { error: r.error };
  } catch (e) {
    return { error: msg(e) };
  }
}

/** Preview HTML with sample personal fields. Blocks that are not valid yet are left out. */
export async function previewAction(input: { mode: "blocks" | "html"; blocks: unknown[]; html: string; previewText: string }): Promise<string> {
  await requireOwner();
  const blocks = input.blocks.flatMap((b) => {
    try {
      return parseBlocks([b]);
    } catch {
      return [];
    }
  });
  const html = await campaignHtml({ mode: input.mode, html: input.html, blocks, previewText: input.previewText });
  return applyMerge(html.replace(/\{\{\s*unsubscribe_url\s*\}\}/g, "#"), { email: "alex@example.com", firstName: "Alex", lastName: "Sample", fields: {} }, "html");
}

export async function duplicateAction(id: string): Promise<{ id: string } | { error: string }> {
  await requireOwner();
  try {
    const c = await duplicateCampaign(id);
    revalidatePath("/campaigns");
    return { id: c.id };
  } catch (e) {
    return { error: msg(e) };
  }
}

export async function deleteAction(id: string): Promise<{ ok: true } | { error: string }> {
  await requireOwner();
  try {
    await deleteCampaign(id);
    revalidatePath("/campaigns");
    return { ok: true };
  } catch (e) {
    return { error: msg(e) };
  }
}
