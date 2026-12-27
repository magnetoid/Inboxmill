"use server";
import { reviewCards } from "@/lib/reviews/email";
import { listReviews } from "@/lib/reviews/service";
import type { CouponSettings, AbTest } from "@/db/schema";
import { countCampaignRecipients, countQuietLeftOut } from "@/lib/campaigns/audience";
import { countRecipients } from "@/lib/contacts/filter";

import { approveRequest, declineRequest } from "@/lib/campaigns/approval";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { can } from "@/lib/roles";
import { listMembers } from "@/lib/team";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n/server";
import type { T } from "@/lib/i18n/translate";
import { showMessage } from "@/lib/campaigns/messages";
import { createCampaign, deleteCampaign, duplicateCampaign, getCampaign, resendDraft, sendTests, sendTextTest, updateCampaign, campaignHtml, endsOf } from "@/lib/campaigns/service";
import { getTextSettings } from "@/lib/channels/settings";
import { parseBlocks, type Block } from "@/lib/email/blocks";
import { deleteTemplate, listTemplates, saveTemplate, STARTERS, type Template } from "@/lib/email/templates";
import type { ThemePatch } from "@/lib/email/theme";
import { readFeed } from "@/lib/email/feed";
import { changeSavedBlock, createSavedBlock, deleteSavedBlock, listSavedBlocks, renameSavedBlock } from "@/lib/email/saved-blocks";
import { subjectIdeas, type Idea } from "@/lib/janus/subjects";
import { baseUrl } from "@/lib/workspace/context";
import { productCategories, searchProducts } from "@/lib/shop/products";
import { sampleHtml } from "@/lib/email/merge";
import { cancelCampaign, pauseCampaign, resendUnconfirmed, resumeCampaign, startCampaign, stopCampaign } from "@/lib/campaigns/send";
import { brokenLinks, hasAddress, lastTests, preflight, sentBytes, type Finding } from "@/lib/campaigns/preflight";
import { getActiveProviderRow } from "@/lib/providers";
import { countLimited, sendingRules } from "@/lib/campaigns/timing";

/** Errors from lib functions are English, marked with m() where they are written: shown here in the reader's language. */
const msg = (t: T, e: unknown) =>
  e instanceof z.ZodError ? (e.issues[0]?.message ? showMessage(t, e.issues[0].message) : t("Check the content.")) : e instanceof Error ? showMessage(t, e.message) : t("Something went wrong.");

export async function newCampaignAction(name: string, channel: "email" | "sms" | "whatsapp" = "email"): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  if (!name.trim()) return { error: t("Give the campaign a name.") };
  const c = await createCampaign(name, ["sms", "whatsapp"].includes(channel) ? channel : "email");
  revalidatePath("/campaigns");
  return { id: c.id };
}

export type DraftPatch = { name?: string; subject?: string; previewText?: string; mode?: "blocks" | "html"; blocks?: Block[]; html?: string; styles?: ThemePatch | null; filter?: unknown; topicId?: string | null; text?: string; abTest?: AbTest | null; coupon?: CouponSettings | null; sendTime?: string; sendHour?: number; ignoreLimit?: boolean; holdoutPercent?: number };

export async function saveDraftAction(id: string, patch: DraftPatch): Promise<{ ok: true } | { error: string }> {
  const me = await requireUser("edit");
  const t = await getT();
  try {
    // A scheduled campaign goes out as it is: only those who may send can change it.
    await updateCampaign(id, patch as never, can(me.role, "send") ? {} : { allowed: ["draft"] });
    return { ok: true };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export async function sendTestAction(id: string, to?: string): Promise<{ ok: string } | { error: string }> {
  const owner = await requireUser("edit");
  const t = await getT();
  try {
    const c = await getCampaign(id);
    if (c && c.channel !== "email") {
      // A text test goes to any number and costs money.
      await requireUser("send");
      const sent = await sendTextTest(id, to ?? "");
      return sent.ok ? { ok: t("Test sent to {to}.", { to: sent.to }) } : { error: showMessage(t, sent.error) };
    }
    // Those who may not send can test only on the team's own addresses.
    if (!can(owner.role, "send") && to?.trim()) {
      const team = new Set((await listMembers()).map((m) => m.email.toLowerCase()));
      if (to.split(/[\s,;]+/).filter(Boolean).some((a) => !team.has(a.toLowerCase()))) return { error: t("Editors can send tests only to people on the team.") };
    }
    const r = await sendTests(id, to?.trim() ? to : owner.email);
    return r.ok ? { ok: t("Test sent to {to}.", { to: r.to.join(", ") }) } : { error: showMessage(t, r.error) };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

/** Preview HTML with sample personal fields. Blocks that are not valid yet are left out. */
export async function previewAction(input: { mode: "blocks" | "html"; blocks: unknown[]; html: string; previewText: string; styles?: ThemePatch | null; campaign?: { id: string; coupon: CouponSettings | null } }): Promise<{ html: string; /** As Gmail counts it. */ size: number }> {
  await requireUser("edit");
  const blocks = input.blocks.flatMap((b) => {
    try {
      return parseBlocks([b]);
    } catch {
      return [];
    }
  });
  // What is scheduled shows the blog posts kept for it, and a flow's shared code has no end.
  const c = input.campaign ? await getCampaign(String(input.campaign.id)).catch(() => null) : null;
  const html = await campaignHtml({ mode: input.mode, html: input.html, blocks, previewText: input.previewText, styles: input.styles, ...(c ? { status: c.status, posts: c.posts, flowId: c.flowId } : {}) });
  return { html: sampleHtml(html, await endsOf({ coupon: input.campaign?.coupon ?? null, couponExpiresAt: c?.couponExpiresAt ?? null, flowId: c?.flowId ?? null })), size: sentBytes(html, await baseUrl()) };
}

const savedView = async () => (await listSavedBlocks()).map(({ id, name, block, emails }) => ({ id, name, block, emails }));
type SavedView = Awaited<ReturnType<typeof savedView>>;
export async function saveBlockAction(name: string, block: unknown): Promise<{ id: string; list: SavedView } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  try {
    const { id } = await createSavedBlock(String(name), block);
    return { id, list: await savedView() };
  } catch (e) {
    return { error: msg(t, e) };
  }
}
/** Changes the saved block, and every draft and template that uses it. */
export async function changeSavedBlockAction(id: string, block: unknown): Promise<{ changed: number; kept: number; list: SavedView } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  try {
    const r = await changeSavedBlock(String(id), block);
    return r.ok ? { changed: r.changed, kept: r.kept, list: await savedView() } : { error: t(r.error) };
  } catch (e) {
    return { error: msg(t, e) };
  }
}
export async function renameSavedBlockAction(id: string, name: string): Promise<SavedView> {
  await requireUser("edit");
  await renameSavedBlock(String(id), String(name));
  return savedView();
}
export async function deleteSavedBlockAction(id: string): Promise<SavedView> {
  await requireUser("edit");
  await deleteSavedBlock(String(id));
  return savedView();
}

/** Looks for a blog at an address. The feed may be somewhere else than the page the owner gave. */
export async function findBlogAction(address: string): Promise<{ url: string; newest: string } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  const given = String(address ?? "").trim();
  const r = await readFeed(/^https?:\/\//i.test(given) ? given : `https://${given}`, { fresh: true });
  return r.ok ? { url: r.url, newest: r.posts[0].title } : { error: showMessage(t, r.error) };
}

export type ReviewChoice = { id: string; rating: number; product: string; words: string };
/** Published reviews to choose from: the ones already in the email, then the newest. */
export async function reviewsToShowAction(chosen: string[]): Promise<ReviewChoice[]> {
  await requireUser("edit");
  const ids = (Array.isArray(chosen) ? chosen : []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 6);
  const [mine, newest] = await Promise.all([reviewCards(ids), listReviews({ status: "published", limit: 100 })]);
  const words = (r: { title: string; text: string }) => [r.title, r.text].filter(Boolean).join(". ").slice(0, 200);
  return [...mine.map((r) => ({ id: r.id, rating: r.rating, product: r.product, words: words(r) })), ...newest.filter((r) => !ids.includes(r.id)).map((r) => ({ id: r.id, rating: r.rating, product: r.productName, words: words(r) }))];
}

export async function productCategoriesAction(): Promise<string[]> {
  await requireUser("edit");
  return productCategories();
}

export async function subjectIdeasAction(id: string): Promise<{ ideas: Idea[] } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  const r = await subjectIdeas(String(id));
  return r.ok ? { ideas: r.ideas } : { error: showMessage(t, r.error) };
}

export async function duplicateAction(id: string): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  try {
    const c = await duplicateCampaign(id);
    revalidatePath("/campaigns");
    return { id: c.id };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

/** A draft for the people who got this campaign and did not open it. */
export async function resendAction(id: string): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  try {
    const c = await resendDraft(id);
    revalidatePath("/campaigns");
    return { id: c.id };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export async function deleteAction(id: string): Promise<{ ok: true } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  try {
    await deleteCampaign(id);
    revalidatePath("/campaigns");
    return { ok: true };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export type CheckView = { findings: Finding[]; tests: { to: string; variant: string | null; ok: boolean; error: string | null; at: string }[] };
/** What to look at before this goes out, and the last tests of it. */
export async function checkAction(id: string): Promise<CheckView> {
  await requireUser("view");
  const c = await getCampaign(id);
  if (!c) return { findings: [], tests: [] };
  const [findings, tests] = await Promise.all([preflight(c), lastTests(id)]);
  return { findings, tests: tests.map((x) => ({ ...x, at: x.at.toISOString() })) };
}

/** Asks the websites the email links to. Takes a few seconds, so it comes after the rest. */
export async function brokenLinksAction(id: string): Promise<string[]> {
  await requireUser("edit");
  const c = await getCampaign(id);
  return c ? brokenLinks(c) : [];
}

/** What the send dialog shows before the owner confirms. */
export async function sendInfoAction(id: string): Promise<{ recipients: number; from: string | null; /** The business name and address are there, or not needed (a text). */ address: boolean; text?: boolean; /** How many the message limit leaves out right now. */ limited?: number; /** Left out because they stopped reading. */ quiet?: number; /** Everyone an email may go to at all. Not said for a text: that goes to people who agreed to it. */ subscribed?: number }> {
  await requireUser("view");
  const c = await getCampaign(id);
  if (c && c.channel !== "email") {
    const t = await getTextSettings();
    const number = c.channel === "sms" ? t?.smsFrom : t?.whatsappFrom;
    return { recipients: await countCampaignRecipients(c), from: number || null, address: true, text: true };
  }
  const p = await getActiveProviderRow();
  const { limitHours } = await sendingRules();
  return {
    quiet: c ? await countQuietLeftOut(c) : 0,
    limited: c && limitHours ? await countLimited(c, limitHours) : 0,
    recipients: c ? await countCampaignRecipients(c) : 0,
    subscribed: await countRecipients(null),
    from: p ? `${p.fromName} <${p.fromEmail}>` : null,
    address: await hasAddress(),
  };
}

export async function startCampaignAction(id: string, at?: string): Promise<{ ok: true; recipients: number; scheduled: boolean } | { error: string }> {
  await requireUser("send");
  const t = await getT();
  const when = at ? new Date(at) : undefined;
  if (when && Number.isNaN(when.getTime())) return { error: t("Choose a date and time.") };
  try {
    const r = await startCampaign(id, { at: when });
    if (!r.ok) return { error: showMessage(t, r.error) };
    revalidatePath("/campaigns");
    return { ok: true, recipients: r.recipients, scheduled: !!when && when.getTime() > Date.now() };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export async function approveRequestAction(id: string, sendNow: boolean, seen: { requestedAt: string; recipients: number }): Promise<{ ok: true; scheduled: boolean } | { error: string }> {
  await requireUser("send");
  const t = await getT();
  try {
    if (!seen || typeof seen.requestedAt !== "string" || !Number.isInteger(seen.recipients) || Number.isNaN(Date.parse(seen.requestedAt))) return { error: t("Open the campaign again and approve from there.") };
    const r = await approveRequest(id, { sendNow, seen });
    revalidatePath("/campaigns");
    revalidatePath(`/campaigns/${id}`);
    revalidatePath("/");
    return r.ok ? { ok: true, scheduled: r.scheduled } : { error: showMessage(t, r.error) };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export async function declineRequestAction(id: string, reason: string): Promise<{ ok: true } | { error: string }> {
  await requireUser("send");
  const t = await getT();
  try {
    const r = await declineRequest(id, reason);
    revalidatePath("/campaigns");
    revalidatePath(`/campaigns/${id}`);
    revalidatePath("/");
    return r.ok ? { ok: true } : { error: showMessage(t, r.error) };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export async function campaignControlAction(id: string, what: "pause" | "resume" | "stop" | "cancel" | "resend"): Promise<{ ok: true } | { error: string }> {
  await requireUser("send");
  const t = await getT();
  try {
    if (what === "pause") await pauseCampaign(id);
    else if (what === "resume") await resumeCampaign(id);
    else if (what === "stop") await stopCampaign(id);
    else if (what === "cancel") await cancelCampaign(id);
    else await resendUnconfirmed(id);
    revalidatePath("/campaigns");
    revalidatePath(`/campaigns/${id}`);
    return { ok: true };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export async function findProductsAction(query: string) {
  await requireUser("edit");
  return searchProducts(String(query ?? ""));
}

export async function listTemplatesAction(): Promise<{ own: Template[]; starters: Template[] }> {
  await requireUser("edit");
  return { own: await listTemplates(), starters: STARTERS };
}
export async function saveTemplateAction(name: string, blocks: unknown[], styles: ThemePatch | null): Promise<{ ok: true } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  try {
    await saveTemplate(String(name), blocks, styles);
    return { ok: true };
  } catch (e) {
    return { error: msg(t, e) };
  }
}
export async function deleteTemplateAction(id: string): Promise<void> {
  await requireUser("edit");
  if (z.uuid().safeParse(id).success) await deleteTemplate(id);
}
