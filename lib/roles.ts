/** Who may do what. Pure: safe to import in client components. See docs/superpowers/specs/2026-12-10-team-accounts.md. */

export const ROLES = ["owner", "admin", "editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];
/** Roles an invitation or a role change can give. There is only ever one owner. */
export const GIVABLE = ["admin", "editor", "viewer"] as const;
export type GivableRole = (typeof GIVABLE)[number];

export type Permission = "view" | "edit" | "send" | "manage";

const GRANTS: Record<Role, readonly Permission[]> = {
  owner: ["view", "edit", "send", "manage"],
  admin: ["view", "edit", "send", "manage"],
  editor: ["view", "edit"],
  viewer: ["view"],
};

export const ROLE_LABEL: Record<Role, string> = { owner: "Owner", admin: "Admin", editor: "Editor", viewer: "Viewer" };
export const ROLE_HINT: Record<Role, string> = {
  owner: "Everything. There is one owner.",
  admin: "Everything except changing the owner: sending, settings and the team.",
  editor: "Writes campaigns, flows, forms, posts and contacts. Cannot send, publish or change settings.",
  viewer: "Sees everything, changes nothing.",
};

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

export function can(role: string | null | undefined, p: Permission): boolean {
  return isRole(role) && GRANTS[role].includes(p);
}
