import { and, count, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { linkOrders } from "@/lib/shop/link";
import { enterFlows } from "@/lib/flows/enter";
import { db } from "@/db";
import { contacts, contactTags, customEvents, reviews, tags } from "@/db/schema";
import { emitContact, type EventType } from "@/lib/events/emit";
import { filterToSql, type Filter } from "./filter";
import { addSuppression, getSuppression, isSuppressed, removeSuppression } from "./suppression";
import { m } from "@/lib/i18n/translate";

export { isSuppressed };
export type Contact = typeof contacts.$inferSelect;
export type ContactStatus = Contact["status"];
export type ContactRow = Contact & { tags: string[] };

export const INVALID_EMAIL = m("Enter a valid email address.");
export const COMPLAINED_LOCKED = m("A contact who reported spam cannot be re-subscribed.");

export function normalizeEmail(raw: string): string | null {
  const e = (raw ?? "").trim().toLowerCase();
  if (e.length > 254) return null;
  if (e.includes("..")) return null;
  const name = /^[^\s@<>()[\]",;:\\.]([^\s@<>()[\]",;:\\]*[^\s@<>()[\]",;:\\.])?$/;
  const host = /^([\p{L}\p{N}]([\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}-]{2,}$/u;
  const [local, domain, more] = e.split("@");
  return more === undefined && name.test(local) && host.test(domain ?? "") ? e : null;
}

async function ensureTagIds(names: string[]): Promise<string[]> {
  const clean = [...new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean))];
  if (!clean.length) return [];
  await db.insert(tags).values(clean.map((name) => ({ name }))).onConflictDoNothing();
  const rows = await db.select({ id: tags.id }).from(tags).where(inArray(tags.name, clean));
  return rows.map((r) => r.id);
}

/** Returns the names of the tags the contact did not have before. */
async function addTags(contactId: string, names: string[]): Promise<string[]> {
  const ids = await ensureTagIds(names);
  if (!ids.length) return [];
  const added = await db.insert(contactTags).values(ids.map((tagId) => ({ contactId, tagId }))).onConflictDoNothing().returning({ tagId: contactTags.tagId });
  if (!added.length) return [];
  return (await db.select({ name: tags.name }).from(tags).where(inArray(tags.id, added.map((a) => a.tagId)))).map((t) => t.name);
}

/** Adds or updates by email. Never changes the status of an existing contact. Tags are added, not replaced. */
export async function upsertContact(input: {
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  fields?: Record<string, string>;
  tags?: string[];
  /** Where a new contact came from. Kept for good; never changed on an existing contact. */
  source?: string;
  /** A new contact who still has to confirm by email. Ignored for an address that exists or is suppressed. */
  pending?: boolean;
  /** From a CSV import: a file of thousands must not start a flow for each of them. */
  fromImport?: boolean;
  /** Set for a contact an agent adds: an agent must never be the one who starts a flow, since a flow sends. */
  noFlows?: boolean;
  /** A buyer who gets messages about their order and nothing else. Ignored for an address that exists. */
  customerOnly?: boolean;
}): Promise<{ contact: Contact; outcome: "added" | "updated" }> {
  const email = normalizeEmail(input.email);
  if (!email) throw new Error(INVALID_EMAIL);
  const [existing] = await db.select().from(contacts).where(eq(contacts.email, email));

  let contact: Contact;
  let outcome: "added" | "updated";
  // Someone known only as a buyer never said yes or no: signing up, being added or imported is their first time.
  const joins = !!existing?.customerOnly && !input.customerOnly;
  if (existing && !joins) {
    const patch: Partial<Contact> = { fields: { ...existing.fields, ...(input.fields ?? {}) } };
    if (input.firstName) patch.firstName = input.firstName.trim();
    if (input.lastName) patch.lastName = input.lastName.trim();
    [contact] = await db.update(contacts).set(patch).where(eq(contacts.id, existing.id)).returning();
    outcome = "updated";
  } else {
    const sup = await getSuppression(email);
    const values = {
      email,
      firstName: input.firstName?.trim() || existing?.firstName || null,
      lastName: input.lastName?.trim() || existing?.lastName || null,
      fields: { ...existing?.fields, ...input.fields },
      source: input.source?.slice(0, 300) || null,
      status: sup ? sup.reason : input.customerOnly ? ("unsubscribed" as const) : input.pending ? ("pending" as const) : ("subscribed" as const),
      statusChangedAt: sup || joins ? new Date() : null,
      customerOnly: !sup && !!input.customerOnly,
    };
    const [made] = joins ? await db.update(contacts).set(values).where(eq(contacts.id, existing.id)).returning() : await db.insert(contacts).values(values).onConflictDoNothing().returning();
    // Someone else made this contact a moment ago, for example the buyer's second order: look again.
    if (!made) return upsertContact(input);
    contact = made;
    outcome = "added";
    // Orders this person placed in the shop, and events about them, from before they were a contact are theirs now.
    await linkOrders(email);
    await db.update(customEvents).set({ contactId: contact.id }).where(and(eq(customEvents.email, email), sql`${customEvents.contactId} is null`));
  }
  if (input.tags?.length) {
    const added = await addTags(contact.id, input.tags);
    // Someone who still has to confirm starts tag flows when they confirm (see confirmSignup), not before.
    if (!input.fromImport && !input.noFlows && contact.status !== "pending") for (const tag of added) await enterFlows({ type: "tag_added", tag }, contact.id);
  }
  if (outcome === "added" && contact.status === "subscribed" && !input.fromImport && !input.noFlows) await enterFlows({ type: "subscribed" }, contact.id);
  // An import of thousands is not thousands of webhook calls.
  if (outcome === "added" && contact.status === "subscribed" && !input.fromImport) await emitContact("contact.subscribed", contact.id, { how: "added" });
  return { contact, outcome };
}

export async function getContact(id: string): Promise<ContactRow | null> {
  const [c] = await db.select().from(contacts).where(eq(contacts.id, id));
  if (!c) return null;
  const t = await db.select({ name: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(eq(contactTags.contactId, id));
  return { ...c, tags: t.map((r) => r.name).sort() };
}

export async function updateContactDetails(id: string, input: { firstName?: string | null; lastName?: string | null; fields?: Record<string, string> }) {
  await db
    .update(contacts)
    .set({ firstName: input.firstName?.trim() || null, lastName: input.lastName?.trim() || null, ...(input.fields ? { fields: input.fields } : {}) })
    .where(eq(contacts.id, id));
}

/**
 * Changes a contact's email status. Suppressed statuses also go on the suppression list.
 * Going back to subscribed needs the owner's say-so and is impossible after a spam complaint.
 */
export async function setStatus(contactId: string, status: ContactStatus, opts: { campaignId?: string; byOwner?: boolean } = {}) {
  const [c] = await db.select().from(contacts).where(eq(contacts.id, contactId));
  if (!c) throw new Error(m("Contact not found."));
  if (status === "subscribed") {
    if (c.status === "subscribed") return;
    if (c.status === "complained") throw new Error(COMPLAINED_LOCKED);
    if (!opts.byOwner) throw new Error(m("Only the owner can re-subscribe a contact."));
    await removeSuppression(c.email);
  } else if (status === "pending") {
    throw new Error(m("Only a website signup can put a contact in waiting."));
  } else {
    if (c.status === "complained" && status !== "complained") return; // a complaint is final
    await addSuppression(c.email, status, opts.campaignId);
  }
  await db.update(contacts).set({ status, statusChangedAt: new Date(), customerOnly: false }).where(eq(contacts.id, contactId));
  if (c.status !== status) await emitContact(`contact.${status}` as EventType, contactId, status === "subscribed" ? { how: "resubscribed" } : opts.campaignId ? { campaign_id: opts.campaignId } : {});
}

/** Deletes the contact. Its suppression entry stays, so re-adding the address keeps it unmailable. */
export async function deleteContact(contactId: string) {
  // What they wrote about products stays, without their name.
  await db.update(reviews).set({ author: "" }).where(eq(reviews.contactId, contactId));
  await db.delete(contacts).where(eq(contacts.id, contactId));
}

export async function setTags(contactId: string, names: string[], opts: { noFlows?: boolean } = {}) {
  const before = new Set((await db.select({ name: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(eq(contactTags.contactId, contactId))).map((t) => t.name));
  await db.delete(contactTags).where(eq(contactTags.contactId, contactId));
  const added = (await addTags(contactId, names)).filter((tag) => !before.has(tag));
  if (opts.noFlows || !added.length) return;
  const [c] = await db.select({ status: contacts.status }).from(contacts).where(eq(contacts.id, contactId));
  if (!c || c.status === "pending") return;
  for (const tag of added) await enterFlows({ type: "tag_added", tag }, contactId);
}

/** Puts one tag on, for a flow. Other flows may start on it, but once a day at most (see enterFlows). */
export async function tagByFlow(contactId: string, name: string): Promise<void> {
  const [added] = await addTags(contactId, [name]);
  if (!added) return;
  const [c] = await db.select({ status: contacts.status }).from(contacts).where(eq(contacts.id, contactId));
  if (c && c.status !== "pending") await enterFlows({ type: "tag_added", tag: added }, contactId, "", { byFlow: true });
}

export async function removeTag(contactId: string, name: string): Promise<void> {
  await db.delete(contactTags).where(and(eq(contactTags.contactId, contactId), inArray(contactTags.tagId, db.select({ id: tags.id }).from(tags).where(sql`lower(${tags.name}) = ${name.trim().toLowerCase()}`))));
}

export async function listTagNames(): Promise<string[]> {
  return (await db.select({ name: tags.name }).from(tags).orderBy(tags.name)).map((r) => r.name);
}

export async function listContacts(opts: { search?: string; filter?: Filter | null; where?: SQL; page: number; pageSize: number }) {
  const conds: SQL[] = [];
  const q = opts.search?.trim();
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    conds.push(or(ilike(contacts.email, like), ilike(contacts.firstName, like), ilike(contacts.lastName, like))!);
  }
  if (opts.filter) conds.push(await filterToSql(opts.filter));
  if (opts.where) conds.push(opts.where);
  const where = conds.length ? and(...conds) : undefined;

  const [{ n }] = await db.select({ n: count() }).from(contacts).where(where);
  const rows = await db
    .select()
    .from(contacts)
    .where(where)
    .orderBy(desc(contacts.createdAt), contacts.email)
    .limit(opts.pageSize)
    .offset((Math.max(1, opts.page) - 1) * opts.pageSize);

  const ids = rows.map((r) => r.id);
  const tagRows = ids.length
    ? await db.select({ contactId: contactTags.contactId, name: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(inArray(contactTags.contactId, ids))
    : [];
  return {
    total: n,
    rows: rows.map((r) => ({ ...r, tags: tagRows.filter((t) => t.contactId === r.id).map((t) => t.name).sort() })),
  };
}

/** Names of extra fields used by any contact, for pickers. */
export async function listFieldNames(): Promise<string[]> {
  const r = await db.execute<{ k: string }>(sql`select distinct jsonb_object_keys(fields) as k from contacts order by 1 limit 200`);
  return r.rows.map((x) => x.k);
}

export async function audienceCounts() {
  const r = await db.execute<{ status: string; n: number }>(sql`select case when customer_only then 'customers' else status::text end as status, count(*)::int as n from contacts group by 1`);
  const by = Object.fromEntries(r.rows.map((x) => [x.status, x.n])) as Record<string, number>;
  return { total: Object.values(by).reduce((a, b) => a + b, 0), subscribed: by.subscribed ?? 0, unsubscribed: by.unsubscribed ?? 0, bounced: by.bounced ?? 0, complained: by.complained ?? 0, pending: by.pending ?? 0, customers: by.customers ?? 0 };
}
