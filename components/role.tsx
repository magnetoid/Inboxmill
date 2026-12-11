"use client";

import { createContext, useContext } from "react";
import { m } from "@/lib/i18n/translate";
import { can, type Permission, type Role } from "@/lib/roles";

const RoleContext = createContext<Role>("viewer");

/** Says which buttons to show. The server checks every action again; this only spares people buttons that would refuse them. */
export function RoleProvider({ role, children }: { role: Role; children: React.ReactNode }) {
  return <RoleContext.Provider value={role}>{children}</RoleContext.Provider>;
}

export function useRole(): Role {
  return useContext(RoleContext);
}

export function useCan(p: Permission): boolean {
  return can(useContext(RoleContext), p);
}

export const SEND_ONLY = m("Only the owner and admins can send, publish or approve.");
export const EDIT_ONLY = m("Viewers cannot change anything. Ask the owner or an admin for a different role.");
