import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { forms, type FormContent, type FormTrigger } from "@/db/schema";
import { MAX_PRIZES, publicContent } from "./form-content";
import { getActiveProviderRow } from "@/lib/providers";
import { customerT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";

export type Form = typeof forms.$inferSelect;
export type FormKind = Form["kind"];
export type FormStatus = Form["status"];
export const FORM_KINDS = ["popup", "slide_in", "bar", "embedded", "stock"] as const;
const NOTE_MISSING = m("Write what people agree to when they give their phone number, and choose SMS, WhatsApp or both.");
export const NEEDS_PROVIDER = m("Connect a mail provider in Settings first, or switch off “Confirm by email”.");

const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, m("Use a colour like #1f44d6."));
const content = z.object({
  heading: z.string().trim().max(120),
  text: z.string().trim().max(500),
  button: z.string().trim().min(1).max(40),
  success: z.string().trim().min(1).max(300),
  askFirstName: z.boolean(),
  background: colour,
  ink: colour,
  accent: colour,
  askPhone: z.boolean().optional(),
  phoneNote: z.string().trim().max(300).optional(),
  phoneChannels: z.array(z.enum(["sms", "whatsapp"])).max(2).optional(),
  steps: z.boolean().optional(),
  stepHeading: z.string().trim().max(120).optional(),
  wheel: z
    .object({
      prizes: z
        .array(z.object({ label: z.string().trim().min(1, m("Name every prize.")).max(40), code: z.string().trim().max(60).optional(), weight: z.number().int().min(0).max(100) }))
        .min(2, m("A wheel needs at least two prizes."))
        .max(MAX_PRIZES)
        .refine((p) => p.some((x) => x.weight > 0), m("At least one prize needs a chance above 0.")),
    })
    .nullable()
    .optional(),
}).refine((c) => !c.askPhone || (!!c.phoneNote && !!c.phoneChannels?.length), NOTE_MISSING);
const trigger = z.object({
  when: z.enum(["delay", "scroll", "exit"]),
  seconds: z.number().int().min(0).max(600),
  percent: z.number().int().min(1).max(100),
  /** Empty means every page. Otherwise the page address must contain this text; * matches anything. */
  pages: z.string().trim().max(200),
  againAfterDays: z.number().int().min(0).max(365),
});
const tagList = z.array(z.string().trim().min(1).max(50)).max(20);

export const defaultContent = (): FormContent => ({
  heading: m("Join our letter"),
  text: m("New arrivals and offers, about twice a month. Unsubscribe any time."),
  button: m("Subscribe"),
  success: m("Thank you. Check your inbox to confirm."),
  askFirstName: false,
  background: "#ffffff",
  ink: "#14213d",
  accent: "#1f44d6",
});
const stockContent = (): FormContent => ({
  ...defaultContent(),
  heading: m("Sold out for now"),
  text: m("Leave your email and we write when it is back. You also get our news; unsubscribe any time."),
  button: m("Tell me when it is back"),
  success: m("Thank you. If you are new here, check your inbox to confirm."),
});
export const defaultTrigger = (): FormTrigger => ({ when: "delay", seconds: 5, percent: 50, pages: "", againAfterDays: 14 });

export async function createForm(input: { name: string; kind: FormKind }): Promise<Form> {
  const kind = z.enum(FORM_KINDS).parse(input.kind);
  // The words a new form starts with are for the shop's customers, in their language. The owner changes them as they like.
  const tc = await customerT();
  const base = kind === "stock" ? stockContent() : defaultContent();
  const words = { ...base, heading: tc(base.heading), text: tc(base.text), button: tc(base.button), success: tc(base.success) };
  const [row] = await db
    .insert(forms)
    .values({ name: input.name.trim().slice(0, 120) || "Untitled form", kind, content: words, trigger: defaultTrigger() })
    .returning();
  return row;
}

export async function getForm(id: string): Promise<Form | null> {
  const [row] = await db.select().from(forms).where(eq(forms.id, id));
  return row ?? null;
}

export const listForms = (): Promise<Form[]> => db.select().from(forms).orderBy(desc(forms.createdAt));
export const listLiveForms = (): Promise<Form[]> => db.select().from(forms).where(eq(forms.status, "live")).orderBy(forms.createdAt);

export type FormPatch = { name?: string; content?: unknown; /** The other version of an A/B test; null ends the test. */ contentB?: unknown; trigger?: unknown; tags?: unknown; confirm?: boolean };

/** Changes a form. Throws a zod error on values outside what the script can show. */
export async function updateForm(id: string, patch: FormPatch): Promise<Form> {
  const current = await getForm(id);
  if (!current) throw new Error(m("This form no longer exists."));
  const set: Partial<typeof forms.$inferInsert> = {};
  if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 120) || "Untitled form";
  if (patch.content !== undefined) set.content = content.parse(patch.content);
  if (patch.contentB !== undefined) {
    set.contentB = patch.contentB === null ? null : content.parse(patch.contentB);
    // Numbers of an earlier test must not count in this one.
    if (set.contentB && !current.contentB) set.testStartedAt = new Date();
  }
  if ((current.kind === "bar" || current.kind === "stock") && (set.content?.wheel || set.contentB?.wheel)) throw new Error(m("A wheel fits only in a popup, a slide-in or a form on the page."));
  if (patch.trigger !== undefined) set.trigger = trigger.parse(patch.trigger);
  if (patch.tags !== undefined) set.tags = [...new Set(tagList.parse(patch.tags))];
  if (patch.confirm !== undefined) set.confirm = !!patch.confirm;
  if (set.confirm === true && current.status === "live" && !(await getActiveProviderRow())) throw new Error(NEEDS_PROVIDER);
  if (!Object.keys(set).length) return current;
  const [row] = await db.update(forms).set(set).where(eq(forms.id, id)).returning();
  return row;
}

export async function setFormStatus(id: string, status: "live" | "paused"): Promise<{ ok: true } | { ok: false; error: string }> {
  const f = await getForm(id);
  if (!f) return { ok: false, error: m("This form no longer exists.") };
  // A live form that needs a confirmation email nobody can send would leave every signup waiting for good.
  if (status === "live" && f.confirm && !(await getActiveProviderRow())) return { ok: false, error: NEEDS_PROVIDER };
  await db.update(forms).set({ status }).where(eq(forms.id, id));
  return { ok: true };
}

export async function deleteForm(id: string): Promise<void> {
  await db.delete(forms).where(eq(forms.id, id));
}

/** What the script needs to show a form. Nothing else about the form leaves the app. */
export const publicForm = (f: Form) => ({ id: f.id, kind: f.kind, content: publicContent(f.content), ...(f.contentB ? { contentB: publicContent(f.contentB) } : {}), trigger: f.trigger });
