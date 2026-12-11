import { createHash } from "node:crypto";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Meta: trimmed and lower-cased, then SHA-256 in lower-case hex. */
export const metaHash = (email: string): string => sha(email.trim().toLowerCase());

/** Google: as Meta, and for Gmail addresses the dots and any +tag of the name are left out. */
export function googleHash(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  const domain = e.slice(at + 1);
  if (at > 0 && (domain === "gmail.com" || domain === "googlemail.com")) return sha(`${e.slice(0, at).replace(/\+.*$/, "").replace(/\./g, "")}@${domain}`);
  return sha(e);
}
