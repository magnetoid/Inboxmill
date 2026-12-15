"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { countRecipients, parseFilter } from "@/lib/contacts/filter";
import { readFilter } from "@/lib/contacts/filter-schema";
import { countCampaignRecipients } from "@/lib/campaigns/audience";
import { deleteSavedFilter, FilterError, upsertSavedFilter } from "@/lib/contacts/saved-filters";
import { filterOptions, type FilterOptions } from "@/lib/contacts/filter-refs";
import type { Filter } from "@/lib/contacts/filter-types";
import { filterFromWords } from "@/lib/janus/filter";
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
  let id: string;
  try {
    id = await upsertSavedFilter({ id: input.id, name, filter });
  } catch (e) {
    if (e instanceof FilterError) return { error: t(e.message) };
    throw e;
  }
  revalidatePath("/audience");
  return { ok: true, id };
}

export async function removeFilter(id: string): Promise<ActionResult> {
  await requireUser("edit");
  const [r, t] = await Promise.all([deleteSavedFilter(id), getT()]);
  if (!r.ok) return { error: t("This filter is in use: {list}. Take it out there first.", { list: r.usedBy.map((n) => `“${n}”`).join(", ") }) };
  revalidatePath("/audience");
  return { ok: true };
}

/** How many people a filter keeps, or null while a condition in it is not finished. With a campaign's topic or channel, counted the way that campaign will send. */
export async function previewCount(filter: unknown, campaign?: { topicId?: string | null; channel?: string; resendOf?: string | null }): Promise<number | null> {
  await requireUser("view");
  const asked = filter === null ? null : readFilter(filter);
  if (filter !== null && !asked) return null;
  if (campaign)
    return countCampaignRecipients({ filter: asked, topicId: campaign.topicId ?? null, channel: campaign.channel, resendOf: campaign.resendOf });
  return countRecipients(asked);
}

/** Everything a filter can name: tags, categories, forms, the owner's own events, and the 2,000 most recently changed products. */
export async function loadFilterOptions(): Promise<FilterOptions> {
  await requireUser("view");
  return filterOptions({ products: 2000 });
}

/** Janus turns a description into a filter for the editor. Nothing is saved. As in the chat, only the owner and admins talk to Janus. */
export async function describeToFilter(words: string): Promise<{ ok: true; filter: Filter } | { ok: false; error: string }> {
  await requireUser("manage");
  const [r, t] = await Promise.all([filterFromWords(words), getT()]);
  return r.ok ? r : { ok: false, error: t(r.error) };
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
