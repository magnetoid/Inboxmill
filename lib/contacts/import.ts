import Papa from "papaparse";
import { and, eq, inArray, isNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, imports, messages, sends } from "@/db/schema";
import { forgetFieldNames, hiddenAddress, normalizeEmail, setStatus, upsertContact } from "./service";
import { addSuppression, getSuppression, type SuppressionReason } from "./suppression";
import { normalizePhone, setChannelConsent, setPhone } from "@/lib/channels/consent";
import { enqueue, getBoss, JOBS } from "@/lib/queue";
import { isStopping } from "@/lib/stopping";
import { recordSizes } from "./growth";
import { m } from "@/lib/i18n/translate";

export type Target = "email" | "firstName" | "lastName" | "tags" | "status" | "phone" | "smsConsent" | "whatsappConsent" | { field: string } | "ignore";
export type Mapping = Record<string, Target>;

export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_ROWS = 200_000;
export const TOO_LARGE = m("This file is too large. Split it and import in parts.");
export const NO_EMAIL = m("Choose which column holds the email address.");
const CHUNK = 500;
/** What counts as "agreed" in a consent column. Anything else, also an empty cell, changes nothing. */
const YES = /^(yes|y|true|1|x)$/i;
/** Words in a status column, as our own export writes them, that mean this person must not be emailed. The strongest comes last. */
const STOPPED: readonly string[] = ["unsubscribed", "bounced", "complained"] satisfies SuppressionReason[];
/** A running import that showed life this recently is not started again. */
const ALIVE_MS = 5 * 60_000;
/** An import without a sign of life for this long is over: the queue tries four times, for two hours at most each. */
const ABANDONED_MS = 24 * 3_600_000;

/** Our own export puts a ' before a cell that looks like a formula, also before a phone number (see csvCell). */
const cellText = (v: string | undefined) => (v ?? "").trim().replace(/^'(?=[=+\-@])/, "");

const stripBom = (s: string) => s.replace(/^﻿/, "");

function parseAll(csv: string): string[][] {
  // The separator is guessed as for the header the owner saw: empty lines on top would lead to another guess.
  const { delimiter } = Papa.parse<string[]>(stripBom(csv), { preview: 1, skipEmptyLines: "greedy", delimiter: "" }).meta;
  const rows = Papa.parse<string[]>(stripBom(csv), { skipEmptyLines: false, delimiter }).data;
  // papaparse yields one trailing [""] row for a final newline
  if (rows.length && rows.at(-1)!.length === 1 && rows.at(-1)![0] === "") rows.pop();
  return rows;
}

export function parseCsvHeader(csv: string): { columns: string[]; sample: string[][] } {
  const r = Papa.parse<string[]>(stripBom(csv), { preview: 6, skipEmptyLines: "greedy", delimiter: "" });
  const [header = [], ...rest] = r.data;
  return { columns: header.map((h) => h.trim()), sample: rest.slice(0, 5) };
}

export function guessMapping(columns: string[]): Mapping {
  const m: Mapping = {};
  for (const c of columns) {
    const k = c.toLowerCase().replace(/[\s_-]+/g, "");
    if (k === "email" || k === "emailaddress") m[c] = "email";
    else if (k === "firstname" || k === "givenname") m[c] = "firstName";
    else if (k === "lastname" || k === "surname" || k === "familyname") m[c] = "lastName";
    else if (k === "tags" || k === "tag") m[c] = "tags";
    else if (k === "status") m[c] = "status";
    else if (k === "phone" || k === "phonenumber" || k === "mobile" || k === "mobilephone" || k === "cell") m[c] = "phone";
    else if (k === "smsconsent" || k === "acceptssms" || k === "smsoptin") m[c] = "smsConsent";
    else if (k === "whatsappconsent" || k === "acceptswhatsapp" || k === "whatsappoptin") m[c] = "whatsappConsent";
    else m[c] = { field: c };
  }
  return m;
}

/**
 * Which of these numbers and addresses were here before: a number we texted, an address of a contact deleted since.
 * A STOP is written down now (text_stops), but was not always: any of them may have sent one before that, and a file does not
 * make them agree again.
 */
async function hereBefore(numbers: string[], addresses: string[]): Promise<Set<string>> {
  if (!numbers.length || !addresses.length) return new Set();
  const hidden = new Map(addresses.map((a) => [hiddenAddress(a), a]));
  const name = sql<string>`left(${sends.email}, ${sql.raw(String(hiddenAddress("").length))})`;
  const [byFlow, byCampaign, deleted] = [
    await db.selectDistinct({ phone: messages.to }).from(messages).where(inArray(messages.to, numbers)),
    await db.selectDistinct({ phone: sends.phone }).from(sends).where(inArray(sends.phone, numbers)),
    // Deletions from before the address was hidden left it as it was.
    await db.selectDistinct({ name, email: sends.email }).from(sends).where(and(isNull(sends.contactId), or(inArray(name, [...hidden.keys()]), inArray(sends.email, addresses)))),
  ];
  return new Set([...byFlow, ...byCampaign].map((r) => r.phone!).concat(deleted.map((r) => hidden.get(r.name) ?? r.email)));
}

/** Validates the file and mapping and stores an import, ready for runImport. */
export async function createImport(input: { fileName: string; csv: string; mapping: Mapping; /** Who started it (their email), and when they confirmed that these people agreed to get email. */ startedBy?: string; consentAt?: Date }): Promise<string> {
  if (Buffer.byteLength(input.csv) > MAX_BYTES) throw new Error(TOO_LARGE);
  let lines = 0;
  for (let i = input.csv.indexOf("\n"); i !== -1; i = input.csv.indexOf("\n", i + 1)) if (++lines > MAX_ROWS + 1) throw new Error(TOO_LARGE);
  if (!Object.values(input.mapping).includes("email")) throw new Error(NO_EMAIL);
  const [row] = await db.insert(imports).values({ fileName: input.fileName.slice(0, 200), csv: input.csv, mapping: input.mapping, startedBy: input.startedBy, consentAt: input.consentAt }).returning({ id: imports.id });
  return row.id;
}

/** Job body: imports every row, updating progress after each chunk. When the worker stops, the next one goes on at the row after the last. */
export async function runImport(importId: string): Promise<void> {
  const [imp] = await db.select().from(imports).where(eq(imports.id, importId));
  // Without its file it was given up (see pruneImports).
  if (!imp || imp.status === "done" || !imp.csv) return;
  // The queue may start a job again while a slow first run is still going. Leave a live run alone.
  if (imp.status === "running" && imp.heartbeatAt && Date.now() - imp.heartbeatAt.getTime() < ALIVE_MS) return;
  // Every row counts as one of the three, so together they say where a stopped run ended. After a crash that is not certain: from the top.
  const sofar = imp.status === "queued" ? { added: imp.added, updated: imp.updated, skipped: imp.skipped, skipReasons: imp.skipReasons } : { added: 0, updated: 0, skipped: 0, skipReasons: {} };
  await db.update(imports).set({ ...sofar, status: "running", heartbeatAt: new Date() }).where(eq(imports.id, importId));

  try {
    const lines = parseAll(imp.csv);
    // The header is the first line that says something, as on the screen where the columns were matched.
    const top = lines.findIndex((cells) => cells.some((v) => v.trim()));
    const [header = [], ...rows] = top < 0 ? [] : lines.slice(top);
    const cols = header.map((h) => h.trim());
    const mapping = imp.mapping as Mapping;
    const targetAt = cols.map((c) => mapping[c] ?? "ignore");
    await db.update(imports).set({ total: rows.length }).where(eq(imports.id, importId));

    let { added, updated, skipped } = sofar;
    const reasons: Record<string, number> = { ...sofar.skipReasons };
    const asksConsent = targetAt.includes("smsConsent") || targetAt.includes("whatsappConsent");
    /** Something the owner should know about a row, also when the row itself was imported. */
    const note = (why: string) => {
      reasons[why] = (reasons[why] ?? 0) + 1;
    };
    const skip = (why: string) => {
      skipped++;
      note(why);
    };

    for (let start = added + updated + skipped; start < rows.length; start += CHUNK) {
      const chunk = rows.slice(start, start + CHUNK);
      const all = (target: Target, read: (v: string) => string | null) => (asksConsent ? chunk.flatMap((cells) => targetAt.flatMap((t, i) => (t === target && read(cellText(cells[i]))) || [])) : []);
      const numbers = all("phone", normalizePhone);
      /** Numbers someone here has. Whether they agreed is looked up for each row: a STOP can arrive in the meantime. */
      const taken = new Set(numbers.length ? (await db.select({ phone: contacts.phone }).from(contacts).where(inArray(contacts.phone, numbers))).map((c) => c.phone) : []);
      const before = await hereBefore(numbers, all("email", normalizeEmail));
      for (const cells of chunk) {
        if (isStopping()) {
          await db.update(imports).set({ status: "queued", added, updated, skipped, skipReasons: reasons, heartbeatAt: null }).where(eq(imports.id, importId));
          await enqueue(JOBS.importContacts, { importId }, { startAfter: 30 });
          return;
        }
        if (cells.every((v) => !v?.trim())) {
          skip(m("Empty row"));
          continue;
        }
        let email = "";
        let firstName: string | undefined, lastName: string | undefined;
        const tags: string[] = [];
        const fields: Record<string, string> = {};
        let phone = "";
        let stopped: SuppressionReason | undefined;
        let confirmed: boolean | undefined;
        const agreed: { sms?: boolean; whatsapp?: boolean } = {};
        /** With two such columns a no in either is a no. An empty cell says nothing. */
        const yes = (sofar: boolean | undefined, v: string) => (v ? YES.test(v) && sofar !== false : sofar);
        targetAt.forEach((t, i) => {
          const v = cellText(cells[i]);
          // Two columns can be matched to the same thing: an empty one does not wipe what the other says.
          if (t === "email") email = v || email;
          else if (t === "firstName") firstName = v || firstName;
          else if (t === "lastName") lastName = v || lastName;
          else if (t === "status") {
            const s = v.toLowerCase();
            // A file can have two such columns, when an earlier import kept one as an extra field.
            if (STOPPED.includes(s)) {
              if (STOPPED.indexOf(s) > STOPPED.indexOf(stopped ?? "")) stopped = s as SuppressionReason;
            } else if (s === "subscribed" || s === "pending") confirmed ??= s === "subscribed";
            // Another word may mean anything ("lead", "vip"): keep it as an extra field, change nothing else.
            else if (v) fields[cols[i]] = v;
          } else if (t === "phone") phone = v || phone;
          else if (t === "smsConsent") agreed.sms = yes(agreed.sms, v);
          else if (t === "whatsappConsent") agreed.whatsapp = yes(agreed.whatsapp, v);
          else if (t === "tags") tags.push(...v.split(/[,;]/).map((x) => x.trim()).filter(Boolean));
          else if (typeof t === "object" && v) fields[t.field] = v;
        });
        const address = normalizeEmail(email);
        if (!address) {
          skip(m("Not a valid email"));
          continue;
        }
        const waiting = confirmed === false && !stopped;
        const [here] = stopped || waiting ? await db.select({ customerOnly: contacts.customerOnly }).from(contacts).where(eq(contacts.email, address)) : [];
        // Someone already here only gets their details updated: that subscribes nobody.
        if (waiting && (!here || here.customerOnly)) {
          skip(m("Has not confirmed the signup yet"));
          continue;
        }
        // Our export calls a buyer who never signed up "unsubscribed" too. Here we know better, and they stay a buyer.
        const buyer = stopped === "unsubscribed" && !!here?.customerOnly;
        // Another tool's list may mean it, though, and the file does not say which it is.
        if (buyer) note(m("Unsubscribed in the file, but only a buyer here: not put on the do-not-email list"));
        // Before the contact is made, so it is never subscribed. A reason already known here stays, unless the file reports spam.
        if (stopped && !buyer && (stopped === "complained" || !(await getSuppression(email)))) await addSuppression(email, stopped);
        const r = await upsertContact({ email, firstName, lastName, fields, tags, source: `import: ${imp.fileName}`, fromImport: true, customerOnly: buyer });
        if (r.outcome === "added") added++;
        else updated++;
        const { status } = r.contact;
        if (stopped && (status === "subscribed" || status === "pending" || (stopped === "complained" && status !== "complained"))) await setStatus(r.contact.id, stopped, { fromImport: true });
        if (!phone) continue;
        // A number that is not a full international one is left out, and with it the consent. So is one that differs from
        // the number we have, since a new number clears the consent given for the old one: the file only ever adds.
        const full = normalizePhone(phone);
        if (!full) note(m("Phone number left out, not a full number with country code"));
        else if (r.contact.phone && r.contact.phone !== full) note(m("Phone number kept, the file has a different one"));
        else {
          const had = { sms: r.contact.smsConsentAt, whatsapp: r.contact.whatsappConsentAt };
          const isNew = !r.contact.phone;
          if (isNew && !(await setPhone(r.contact.id, full)).ok) continue;
          const asked = (["sms", "whatsapp"] as const).filter((ch) => agreed[ch] && !had[ch]);
          // Someone else with this number and without consent may have taken it back by replying STOP.
          const others = isNew && asked.length && taken.has(full) ? await db.select({ sms: contacts.smsConsentAt, whatsapp: contacts.whatsappConsentAt }).from(contacts).where(and(eq(contacts.phone, full), ne(contacts.id, r.contact.id))) : [];
          taken.add(full);
          const returns = isNew && !others.length && (before.has(full) || before.has(address));
          const may = asked.filter((ch) => isNew && !returns && others.every((o) => o[ch]));
          let stop = false;
          // The STOP is looked up in the same step that writes the consent, so one that arrives now still counts.
          for (const ch of may) if (!(await setChannelConsent(r.contact.id, ch, true, { keepStop: true })).ok) stop = true;
          if (stop) note(m("Agreement to texts left out, this number took it back before"));
          else if (may.length < asked.length) note(returns ? m("Agreement to texts left out, this person or number was here before") : m("Agreement to texts not changed, the number was already here"));
        }
      }
      await db.update(imports).set({ added, updated, skipped, skipReasons: reasons, heartbeatAt: new Date() }).where(eq(imports.id, importId));
    }
    // the file is no longer needed once imported
    await db.update(imports).set({ status: "done", csv: "" }).where(eq(imports.id, importId));
    await forgetFieldNames();
    await recordSizes().catch((e) => console.error("[segments] counting sizes failed", e instanceof Error ? e.message : e));
  } catch (e) {
    // Another try needs the file. After the last one nothing does, and it is full of addresses.
    const over = await lastTry(importId).catch(() => false);
    await db.update(imports).set({ status: "failed", error: e instanceof Error ? e.message : String(e), ...(over ? { csv: "" } : {}) }).where(eq(imports.id, importId));
    throw e;
  }
}

/** Whether the queue will not start this import again once the present try has failed. When that is not certain: false. */
async function lastTry(importId: string): Promise<boolean> {
  const jobs = await (await getBoss()).findJobs<{ importId: string }>(JOBS.importContacts, { data: { importId } });
  const open = jobs.filter((j) => j.state === "created" || j.state === "retry" || j.state === "active");
  return open.length > 0 && open.every((j) => j.state === "active" && j.retryCount >= j.retryLimit);
}

/** Every night: deletes the files of imports that failed or were abandoned. One that still waits in the queue keeps its file. */
export async function pruneImports(now = new Date()): Promise<void> {
  const waiting = await (await getBoss()).findJobs<{ importId: string }>(JOBS.importContacts, { queued: true, limit: 100_000 });
  await db
    .update(imports)
    .set({ csv: "", status: "failed", error: sql`coalesce(${imports.error}, ${m("The import did not finish. Upload the file again.")})` })
    .where(
      and(
        ne(imports.status, "done"),
        ne(imports.csv, ""),
        lt(sql`coalesce(${imports.heartbeatAt}, ${imports.createdAt})`, new Date(now.getTime() - ABANDONED_MS).toISOString()),
        notInArray(imports.id, waiting.map((j) => j.data.importId)),
      ),
    );
}

export async function getImport(id: string) {
  const [row] = await db
    .select({ id: imports.id, status: imports.status, fileName: imports.fileName, total: imports.total, added: imports.added, updated: imports.updated, skipped: imports.skipped, skipReasons: imports.skipReasons, error: imports.error })
    .from(imports)
    .where(eq(imports.id, id));
  return row ?? null;
}

