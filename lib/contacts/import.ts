import Papa from "papaparse";
import { linkOrders } from "@/lib/shop/link";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { imports } from "@/db/schema";
import { normalizeEmail, upsertContact } from "./service";

export type Target = "email" | "firstName" | "lastName" | "tags" | { field: string } | "ignore";
export type Mapping = Record<string, Target>;

export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_ROWS = 200_000;
export const TOO_LARGE = "This file is too large. Split it and import in parts.";
export const NO_EMAIL = "Choose which column holds the email address.";
const CHUNK = 500;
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
          skip("Empty row");
          continue;
        }
        let email = "";
        let firstName: string | undefined, lastName: string | undefined;
        const tags: string[] = [];
        const fields: Record<string, string> = {};
        targetAt.forEach((t, i) => {
          const v = (cells[i] ?? "").trim();
          if (t === "email") email = v;
          else if (t === "firstName") firstName = v || undefined;
          else if (t === "lastName") lastName = v || undefined;
          else if (t === "tags") tags.push(...v.split(/[,;]/).map((x) => x.trim()).filter(Boolean));
          else if (typeof t === "object" && v) fields[t.field] = v;
        });
        if (!normalizeEmail(email)) {
          skip("Not a valid email");
          continue;
        }
        const r = await upsertContact({ email, firstName, lastName, fields, tags });
        if (r.outcome === "added") added++;
        else updated++;
      }
      await db.update(imports).set({ added, updated, skipped, skipReasons: reasons, heartbeatAt: new Date() }).where(eq(imports.id, importId));
    }
    // the file is no longer needed once imported
    // Orders placed in the shop by people who were just imported are theirs now.
    await linkOrders();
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

