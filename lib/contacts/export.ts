// Contacts as a CSV file, written a batch at a time so a large list never sits in memory.
import { and, asc, gt, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { filterToSql, type Filter } from "./filter";
import { listFieldNames } from "./service";

const FIXED = ["email", "first_name", "last_name", "status", "phone", "sms_consent", "whatsapp_consent", "tags", "created_at"];

/**
 * One CSV cell. Text that starts like a formula gets a leading ' so a spreadsheet shows it rather than running it.
 * Cells with a comma, quote or line break are quoted.
 */
export function csvCell(v: unknown): string {
  if (v == null) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const line = (cells: unknown[]) => cells.map(csvCell).join(",") + "\r\n";

/** Every contact the filter keeps (any status), header first. */
export async function* exportContacts(filter: Filter | null, opts: { batch?: number } = {}): AsyncGenerator<string> {
  const batch = opts.batch ?? 1000;
  // Read now: a column that was added a moment ago must not be missing.
  const fields = (await listFieldNames({ fresh: true })).sort();
  yield line([...FIXED, ...fields]);
  let after: string | null = null;
  for (;;) {
    const rows = await db
      .select({
        id: contacts.id,
        email: contacts.email,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        status: contacts.status,
        phone: contacts.phone,
        sms: contacts.smsConsentAt,
        whatsapp: contacts.whatsappConsentAt,
        fields: contacts.fields,
        createdAt: contacts.createdAt,
        tags: sql<string>`coalesce((select string_agg(t.name, '; ' order by t.name) from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = "contacts"."id"), '')`,
      })
      .from(contacts)
      .where(and(await filterToSql(filter), after ? gt(contacts.id, after) : undefined))
      .orderBy(asc(contacts.id))
      .limit(batch);
    if (!rows.length) return;
    let out = "";
    for (const r of rows) {
      const f = (r.fields ?? {}) as Record<string, string>;
      out += line([r.email, r.firstName, r.lastName, r.status, r.phone, r.sms ? "yes" : "no", r.whatsapp ? "yes" : "no", r.tags, r.createdAt.toISOString(), ...fields.map((k) => f[k])]);
    }
    yield out;
    after = rows[rows.length - 1].id;
    if (rows.length < batch) return;
  }
}
