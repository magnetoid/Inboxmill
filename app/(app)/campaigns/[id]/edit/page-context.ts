import { createContext, useContext } from "react";
import type { Block } from "@/lib/email/blocks";
import { ONLY_IN_EMAILS } from "@/lib/email/sources";

/** On a landing page: the embedded forms that can stand on it. Null in an email. */
export type PageForms = { id: string; name: string; status: string }[];
export const PageContext = createContext<PageForms | null>(null);
export const usePageForms = () => useContext(PageContext);

/** Whether a kind of block can stand here. */
export const fitsHere = (type: Block["type"], page: boolean) => (page ? !ONLY_IN_EMAILS.includes(type) : type !== "form");
