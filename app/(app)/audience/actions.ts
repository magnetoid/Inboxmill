"use server";

import { revalidatePath } from "next/cache";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { countRecipients, parseFilter } from "@/lib/contacts/filter";
import { countCampaignRecipients } from "@/lib/campaigns/audience";
import { deleteSavedFilter, upsertSavedFilter } from "@/lib/contacts/saved-filters";
import {
  deleteContact,
  normalizeEmail,
  setStatus,
  setTags,
  updateContactDetails,
  upsertContact,
  INVALID_EMAIL,
  type ContactStatus,
} from "@/lib/contacts/service";

import { normalizePhone, setChannelConsent, setPhone } from "@/lib/channels/consent";
import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";

export type ActionResult = { ok: true; id?: string } | { error: string } | undefined;

const splitTags = (s: string) => s.split(/[,;]/).map((t) => t.trim()).filter(Boolean);
const message = async (e: unknown) => (await getT())(e instanceof Error ? e.message : m("Something went wrong. Try again."));

export async function saveContact(_: ActionResult, form: FormData): Promise<ActionResult> {
  await requireUser("edit");
  const id = String(form.get("id") ?? "");
  const firstName = String(form.get("firstName") ?? "");
  const lastName = String(form.get("lastName") ?? "");
  const tags = splitTags(String(form.get("tags") ?? ""));
  try {
    if (id) {
      await updateContactDetails(id, { firstName, lastName });
      await setTags(id, tags);
      revalidatePath("/audience");
      return { ok: true, id };
    }
    const email = normalizeEmail(String(form.get("email") ?? ""));
    if (!email) return { error: (await getT())(INVALID_EMAIL) };
    const { contact } = await upsertContact({ email, firstName, lastName, tags });
    revalidatePath("/audience");
    return { ok: true, id: contact.id };
  } catch (e) {
    return { error: await message(e) };
  }
}

export async function removeContact(id: string) {
  await requireUser("edit");
  await deleteContact(id);
  revalidatePath("/audience");
}

export async function changeStatus(id: string, status: ContactStatus): Promise<ActionResult> {
  await requireUser("edit");
  try {
    await setStatus(id, status, { byOwner: true });
    revalidatePath("/audience");
    return { ok: true };
  } catch (e) {
    return { error: await message(e) };
  }
}

export async function saveFilter(input: { id?: string; name: string; filter: unknown }): Promise<ActionResult> {
  await requireUser("edit");
  const t = await getT();
  const name = input.name.trim();
  if (!name) return { error: t("Give the filter a name.") };
  let filter;
  try {
    filter = parseFilter(input.filter);
  } catch {
    return { error: t("This filter is not valid.") };
  }
  const id = await upsertSavedFilter({ id: input.id, name, filter });
  revalidatePath("/audience");
  return { ok: true, id };
}

export async function removeFilter(id: string) {
  await requireUser("edit");
  await deleteSavedFilter(id);
  revalidatePath("/audience");
}

/** How many people a filter keeps. With a campaign's topic or channel, counted the way that campaign will send. */
export async function previewCount(filter: unknown, campaign?: { topicId?: string | null; channel?: string; resendOf?: string | null }): Promise<number> {
  await requireUser("view");
  if (campaign && (campaign.topicId || campaign.resendOf || (campaign.channel && campaign.channel !== "email")))
    return countCampaignRecipients({ filter: filter === null ? null : parseFilter(filter), topicId: campaign.topicId ?? null, channel: campaign.channel, resendOf: campaign.resendOf });
  return countRecipients(filter === null ? null : parseFilter(filter));
}

/** Products for the "bought a product" condition: the 2,000 most recently changed. */
export async function productOptions(): Promise<{ id: string; name: string }[]> {
  await requireUser("view");
  const rows = await db.select({ id: products.externalId, name: products.name }).from(products).orderBy(desc(products.updatedAt)).limit(2000);
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}


/** The owner states what the person agreed to. A changed number clears both first, so only what is ticked now holds. */
export async function saveChannels(input: { id: string; phone: string; sms: boolean; whatsapp: boolean }): Promise<ActionResult> {
  await requireUser("edit");
  const t = await getT();
  const id = String(input?.id ?? "");
  const phone = String(input?.phone ?? "").trim();
  if (phone && !normalizePhone(phone)) return { error: t("Enter the number with its country code, for example +353 86 123 4567.") };
  if (!phone && (input.sms || input.whatsapp)) return { error: t("Add a phone number first.") };
  const r = await setPhone(id, phone);
  if (!r.ok) return { error: t(r.error) };
  if (phone) {
    await setChannelConsent(id, "sms", !!input.sms);
    await setChannelConsent(id, "whatsapp", !!input.whatsapp);
  }
  revalidatePath(`/audience/${id}`);
  return { ok: true, id };
}
