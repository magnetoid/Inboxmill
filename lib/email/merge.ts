export type MergeContact = { email: string; firstName?: string | null; lastName?: string | null; fields: Record<string, string> };

const TAG = /\{\{\s*([\w.-]+)\s*(?:\|([^}]*))?\}\}/g;

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function lookup(name: string, c: MergeContact): string | null | undefined {
  if (name === "first_name") return c.firstName;
  if (name === "last_name") return c.lastName;
  if (name === "email") return c.email;
  if (name.startsWith("fields.")) return c.fields[name.slice(7)];
  return undefined;
}

/** Fills {{first_name|fallback}}-style tags. Missing values use the fallback or become empty. */
export function applyMerge(template: string, contact: MergeContact, escape: "html" | "none"): string {
  return template.replace(TAG, (_, name: string, fallback?: string) => {
    const v = lookup(name, contact);
    const out = v != null && String(v).trim() !== "" ? String(v) : (fallback?.trim() ?? "");
    return escape === "html" ? escapeHtml(out) : out;
  });
}
