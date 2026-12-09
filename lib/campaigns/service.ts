import { isNull, and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { campaigns } from "@/db/schema";
import { parseFilter } from "@/lib/contacts/filter";
import { parseBlocks, type Block } from "@/lib/email/blocks";
import { getBrand } from "@/lib/email/brand";
import { themeSchema, type ThemePatch } from "@/lib/email/theme";
import { renderBlocks } from "@/lib/email/render";
import { prepareForRecipient } from "@/lib/email/tracking";
import { getActiveProvider, type SendResult } from "@/lib/providers";

export type CampaignStatus = (typeof campaigns.$inferSelect)["status"];
export type Campaign = Omit<typeof campaigns.$inferSelect, "blocks" | "styles"> & { blocks: Block[]; styles: ThemePatch | null };
type Patch = Partial<Pick<Campaign, "name" | "subject" | "previewText" | "mode" | "blocks" | "html" | "filter">> & { styles?: ThemePatch | null };

export const ALREADY_SENT = "This campaign has already been sent and cannot be changed.";
export const FLOW_EMAIL = "This email belongs to a flow. It is sent by the flow.";
export const FLOW_EMAIL_OWNER_ONLY = "This email belongs to a flow. Only the owner can change it, in Flows.";
export const DRAFT_ONLY = "Only a draft can be changed.";
export const NO_PROVIDER = "Connect a mail provider in Settings first.";
const EDITABLE: CampaignStatus[] = ["draft", "scheduled"];

const starter = (): Block[] => [{ id: crypto.randomUUID().slice(0, 8), type: "text", text: "Hi {{first_name|there}},\n\nWrite your message here." }];
const toCampaign = (row: typeof campaigns.$inferSelect): Campaign => ({ ...row, blocks: row.blocks as Block[], styles: row.styles as ThemePatch | null });

/** Said to anyone, agent or owner, who tries to change a campaign that waits for approval. */
export const WAITING = "This campaign waits for the owner's approval and cannot be changed. Withdraw the request first.";

export async function getCampaign(id: string): Promise<Campaign | null> {
  const [row] = await db.select().from(campaigns).where(eq(campaigns.id, id));
  return row ? toCampaign(row) : null;
}

async function mustGet(id: string) {
  const c = await getCampaign(id);
  if (!c) throw new Error("This campaign no longer exists.");
  return c;
}

export async function createCampaign(name: string): Promise<Campaign> {
  const [row] = await db
    .insert(campaigns)
    .values({ name: name.trim().slice(0, 200) || "Untitled campaign", blocks: starter() })
    .returning();
  return toCampaign(row);
}

/**
 * `allowed` is which states may be edited. The owner may correct a scheduled campaign; an agent passes
 * ["draft"], so nothing it writes can reach a campaign the owner has already approved or scheduled.
 */
export async function updateCampaign(id: string, patch: Patch, opts: { allowed?: CampaignStatus[]; byAgent?: boolean } = {}): Promise<Campaign> {
  const allowed = opts.allowed ?? EDITABLE;
  const c = await mustGet(id);
  // A flow sends without anyone pressing Send, so what it sends is the owner's alone to write.
  if (c.status === "awaiting_approval") throw new Error(WAITING);
  if (!EDITABLE.includes(c.status)) throw new Error(ALREADY_SENT);
  if (!allowed.includes(c.status)) throw new Error(DRAFT_ONLY);
  const set: Partial<typeof campaigns.$inferInsert> = {};
  if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 200) || "Untitled campaign";
  if (patch.subject !== undefined) set.subject = patch.subject.slice(0, 300);
  if (patch.previewText !== undefined) set.previewText = patch.previewText.slice(0, 300);
  if (patch.mode !== undefined) set.mode = patch.mode === "html" ? "html" : "blocks";
  if (patch.blocks !== undefined) set.blocks = parseBlocks(patch.blocks);
  if (patch.styles !== undefined) set.styles = patch.styles === null ? null : themeSchema.parse(patch.styles);
  if (patch.html !== undefined) set.html = patch.html.slice(0, 1_000_000);
  if (patch.filter !== undefined) set.filter = patch.filter === null ? null : parseFilter(patch.filter);
  if (!Object.keys(set).length) return c;
  // The status is checked again in the update itself, so an edit cannot slip in beside a send request.
  const [row] = await db.update(campaigns).set(set).where(and(eq(campaigns.id, id), inArray(campaigns.status, allowed))).returning();
  if (!row) throw new Error(allowed.includes("scheduled") ? WAITING : DRAFT_ONLY);
  return toCampaign(row);
}

export async function duplicateCampaign(id: string): Promise<Campaign> {
  const c = await mustGet(id);
  const [row] = await db
    .insert(campaigns)
    .values({ name: `${c.name} (copy)`.slice(0, 200), subject: c.subject, previewText: c.previewText, mode: c.mode, blocks: c.blocks, html: c.html, styles: c.styles, filter: c.filter })
    .returning();
  return toCampaign(row);
}

export async function deleteCampaign(id: string): Promise<void> {
  const c = await mustGet(id);
  if (c.status === "awaiting_approval") throw new Error(WAITING);
  if (c.flowId) throw new Error("This email belongs to a flow. Remove its step in the flow instead.");
  if (c.status !== "draft") throw new Error("Only drafts can be deleted.");
  await db.delete(campaigns).where(eq(campaigns.id, id));
}

export async function listCampaigns(status?: CampaignStatus | CampaignStatus[]): Promise<Campaign[]> {
  // Emails that belong to a flow are not campaigns the owner sends; they show under Flows.
  const rows = await db
    .select()
    .from(campaigns)
    .where(and(isNull(campaigns.flowId), status ? inArray(campaigns.status, Array.isArray(status) ? status : [status]) : undefined))
    .orderBy(desc(campaigns.createdAt));
  return rows.map(toCampaign);
}

/** The campaign's HTML before personal fields and tracking are added. */
export async function campaignHtml(c: Pick<Campaign, "mode" | "html" | "blocks" | "previewText"> & { styles?: ThemePatch | null }): Promise<string> {
  return c.mode === "html" ? c.html : renderBlocks(c.blocks, { previewText: c.previewText, styles: c.styles, brand: await getBrand() });
}

/** Sends one copy to `to` with sample personal fields. Writes nothing to the database. */
export async function sendTest(campaignId: string, to: string): Promise<SendResult> {
  const active = await getActiveProvider();
  if (!active) return { ok: false, permanent: true, error: NO_PROVIDER };
  const c = await mustGet(campaignId);
  const email = prepareForRecipient({
    html: await campaignHtml(c),
    subject: c.subject || c.name,
    contact: { email: to, firstName: "Alex", lastName: "Sample", fields: {} },
    sendId: "test",
    linkIds: new Map(),
  });
  return active.provider.send({ to, subject: `[Test] ${email.subject}`, html: email.html, text: email.text, headers: email.headers });
}
