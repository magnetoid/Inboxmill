"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { can } from "@/lib/roles";
import { countRecipients, parseFilter } from "@/lib/contacts/filter";
import { readFilter } from "@/lib/contacts/filter-schema";
import { countCampaignRecipients } from "@/lib/campaigns/audience";
import { deleteSavedFilter, FilterError, upsertSavedFilter } from "@/lib/contacts/saved-filters";
import { filterOptions, type FilterOptions } from "@/lib/contacts/filter-refs";
import type { Filter } from "@/lib/contacts/filter-types";
import { filterFromWords } from "@/lib/janus/filter";
import {
  deleteContact,
  getContact,
  normalizeEmail,
  setStatus,
  setTags,
  updateContactDetails,
  upsertContact,
  INVALID_EMAIL,
  type ContactStatus,
} from "@/lib/contacts/service";

import { normalizePhone, setChannelConsent, setPhone, stoppedChannels, TEXTS_STOPPED } from "@/lib/channels/consent";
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
  // Putting someone back on the list decides who gets the next campaign, so it takes the same right as sending.
  await requireUser(status === "subscribed" ? "send" : "edit");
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

const TICK_AGAIN = m("This number took its agreement to texts back. Tick the box again only if they agreed since then.");
/**
 * The owner states what the person agreed to. A changed number clears both first, so only what is ticked now holds.
 * `seen` is what the boxes said when the dialog opened: one left alone changes nothing, also when a STOP came in since.
 */
export async function saveChannels(input: { id: string; phone: string; sms: boolean; whatsapp: boolean; seen?: { sms: boolean; whatsapp: boolean } }): Promise<ActionResult | { error: string; /** Boxes to clear, so that the next tick is a new one. */ untick: ("sms" | "whatsapp")[] }> {
  const me = await requireUser("edit");
  const t = await getT();
  const id = String(input?.id ?? "");
  const phone = String(input?.phone ?? "").trim();
  if (phone && !normalizePhone(phone)) return { error: t("Enter the number with its country code, for example +353 86 123 4567.") };
  if (!phone && (input.sms || input.whatsapp)) return { error: t("Add a phone number first.") };
  const before = await getContact(id);
  const same = !!before?.phone && before.phone === normalizePhone(phone);
  const changed = phone ? (["sms", "whatsapp"] as const).filter((ch) => !(same && input.seen && !!input.seen[ch] === !!input[ch])) : [];
  // Undoing a STOP is like re-subscribing someone: not for editors. And nobody undoes one with a box that was ticked for the old number.
  const editor = !can(me.role, "send");
  const leftOver = (ch: "sms" | "whatsapp") => !same && !!input[ch] && !!input.seen?.[ch];
  if (changed.some((ch) => input[ch] && (editor || leftOver(ch)))) {
    const stopped = (await stoppedChannels(phone)).filter((ch) => input[ch]);
    if (editor && stopped.length) return { error: t(TEXTS_STOPPED) };
    const left = stopped.filter(leftOver);
    if (left.length) return { error: t(TICK_AGAIN), untick: left };
  }
  const r = await setPhone(id, phone);
  if (!r.ok) return { error: t(r.error) };
  for (const ch of changed) {
    const set = await setChannelConsent(id, ch, !!input[ch], { keepStop: editor || leftOver(ch) });
    if (!set.ok) return { error: t(set.error) };
  }
  revalidatePath(`/audience/${id}`);
  return { ok: true, id };
}
