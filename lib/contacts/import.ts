import Papa from "papaparse";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { imports } from "@/db/schema";
import { normalizeEmail, upsertContact } from "./service";
import { normalizePhone, setChannelConsent, setPhone } from "@/lib/channels/consent";
import { m } from "@/lib/i18n/translate";

export type Target = "email" | "firstName" | "lastName" | "tags" | "phone" | "smsConsent" | "whatsappConsent" | { field: string } | "ignore";
export type Mapping = Record<string, Target>;

export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_ROWS = 200_000;
export const TOO_LARGE = m("This file is too large. Split it and import in parts.");
export const NO_EMAIL = m("Choose which column holds the email address.");
const CHUNK = 500;
/** What counts as "agreed" in a consent column. Anything else, also an empty cell, changes nothing. */
const YES = /^(yes|y|true|1|x)$/i;
/** A running import that showed life this recently is not started again. */
const ALIVE_MS = 5 * 60_000;

const stripBom = (s: string) => s.replace(/^﻿/, "");

function parseAll(csv: string): string[][] {
  const r = Papa.parse<string[]>(stripBom(csv), { skipEmptyLines: false, delimiter: "" /* auto-detect */ });
  const rows = r.data;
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
    else if (k === "phone" || k === "phonenumber" || k === "mobile" || k === "mobilephone" || k === "cell") m[c] = "phone";
    else if (k === "smsconsent" || k === "acceptssms" || k === "smsoptin") m[c] = "smsConsent";
    else if (k === "whatsappconsent" || k === "acceptswhatsapp" || k === "whatsappoptin") m[c] = "whatsappConsent";
    else m[c] = { field: c };
  }
  return m;
}

/** Validates the file and mapping and stores an import, ready for runImport. */
export async function createImport(input: { fileName: string; csv: string; mapping: Mapping }): Promise<string> {
  if (Buffer.byteLength(input.csv) > MAX_BYTES) throw new Error(TOO_LARGE);
  let lines = 0;
  for (let i = input.csv.indexOf("\n"); i !== -1; i = input.csv.indexOf("\n", i + 1)) if (++lines > MAX_ROWS + 1) throw new Error(TOO_LARGE);
  if (!Object.values(input.mapping).includes("email")) throw new Error(NO_EMAIL);
  const [row] = await db.insert(imports).values({ fileName: input.fileName.slice(0, 200), csv: input.csv, mapping: input.mapping }).returning({ id: imports.id });
  return row.id;
}

/** Job body: imports every row, updating progress after each chunk. */
export async function runImport(importId: string): Promise<void> {
  const [imp] = await db.select().from(imports).where(eq(imports.id, importId));
  if (!imp || imp.status === "done") return;
  // The queue may start a job again while a slow first run is still going. Leave a live run alone.
  if (imp.status === "running" && imp.heartbeatAt && Date.now() - imp.heartbeatAt.getTime() < ALIVE_MS) return;
  await db.update(imports).set({ status: "running", added: 0, updated: 0, skipped: 0, skipReasons: {}, heartbeatAt: new Date() }).where(eq(imports.id, importId));

  try {
    const [header = [], ...rows] = parseAll(imp.csv);
    const cols = header.map((h) => h.trim());
    const mapping = imp.mapping as Mapping;
    const targetAt = cols.map((c) => mapping[c] ?? "ignore");
    await db.update(imports).set({ total: rows.length }).where(eq(imports.id, importId));

    let added = 0, updated = 0, skipped = 0;
    const reasons: Record<string, number> = {};
    const skip = (why: string) => {
      skipped++;
      reasons[why] = (reasons[why] ?? 0) + 1;
    };

    for (let start = 0; start < rows.length; start += CHUNK) {
      for (const cells of rows.slice(start, start + CHUNK)) {
        if (cells.every((v) => !v?.trim())) {
          skip(m("Empty row"));
          continue;
        }
        let email = "";
        let firstName: string | undefined, lastName: string | undefined;
        const tags: string[] = [];
        const fields: Record<string, string> = {};
        let phone = "";
        const agreed = { sms: false, whatsapp: false };
        targetAt.forEach((t, i) => {
          const v = (cells[i] ?? "").trim();
          if (t === "email") email = v;
          else if (t === "firstName") firstName = v || undefined;
          else if (t === "lastName") lastName = v || undefined;
          else if (t === "phone") phone = v;
          else if (t === "smsConsent") agreed.sms = YES.test(v);
          else if (t === "whatsappConsent") agreed.whatsapp = YES.test(v);
          else if (t === "tags") tags.push(...v.split(/[,;]/).map((x) => x.trim()).filter(Boolean));
          else if (typeof t === "object" && v) fields[t.field] = v;
        });
        if (!normalizeEmail(email)) {
          skip(m("Not a valid email"));
          continue;
        }
        const r = await upsertContact({ email, firstName, lastName, fields, tags, fromImport: true });
        if (r.outcome === "added") added++;
        else updated++;
        // A number that is not a full international one is left out, and with it the consent: the file only ever adds.
        if (phone && normalizePhone(phone) && (await setPhone(r.contact.id, phone)).ok) {
          if (agreed.sms) await setChannelConsent(r.contact.id, "sms", true);
          if (agreed.whatsapp) await setChannelConsent(r.contact.id, "whatsapp", true);
        }
      }
      await db.update(imports).set({ added, updated, skipped, skipReasons: reasons, heartbeatAt: new Date() }).where(eq(imports.id, importId));
    }
    // the file is no longer needed once imported
    await db.update(imports).set({ status: "done", csv: "" }).where(eq(imports.id, importId));
  } catch (e) {
    await db.update(imports).set({ status: "failed", error: e instanceof Error ? e.message : String(e) }).where(eq(imports.id, importId));
    throw e;
  }
}

export async function getImport(id: string) {
  const [row] = await db
    .select({ id: imports.id, status: imports.status, fileName: imports.fileName, total: imports.total, added: imports.added, updated: imports.updated, skipped: imports.skipped, skipReasons: imports.skipReasons, error: imports.error })
    .from(imports)
    .where(eq(imports.id, id));
  return row ?? null;
}

