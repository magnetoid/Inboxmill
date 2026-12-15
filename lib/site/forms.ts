import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { forms, type FormContent, type FormTrigger, type FormWho } from "@/db/schema";
import { GAMES, MAX_ANSWERS, MAX_PRIZES, MAX_QUESTIONS, publicContent, THANKS, withThanks } from "./form-content";
import { findDesign, type FormDesign } from "./form-designs";
import { COUNTRIES, zonesOf } from "./countries";
import { getActiveProviderRow } from "@/lib/providers";
import { LOCALES } from "@/lib/i18n/locales";
import { customerCatalog, customerT } from "@/lib/i18n/server";
import { m, makeT } from "@/lib/i18n/translate";

export type Form = typeof forms.$inferSelect;
export type FormKind = Form["kind"];
export type FormStatus = Form["status"];
export const FORM_KINDS = ["popup", "slide_in", "bar", "embedded", "stock"] as const;
const NOTE_MISSING = m("Write what people agree to when they give their phone number, and choose SMS, WhatsApp or both.");
export const NEEDS_PROVIDER = m("Connect a mail provider in Settings first, or switch off “Confirm by email”.");

const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, m("Use a colour like #1f44d6."));
const quiz = z.object({
  questions: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z0-9_]{1,30}$/, m("Name each answer with small letters, numbers and _ only.")),
        text: z.string().trim().min(1, m("Write every question.")).max(160),
        options: z
          .array(z.object({ label: z.string().trim().min(1, m("Write every answer.")).max(60), products: z.array(z.uuid()).max(6).optional() }))
          .min(2, m("Each question needs at least two answers."))
          .max(MAX_ANSWERS),
      }),
    )
    .min(1, m("A quiz needs a question."))
    .max(MAX_QUESTIONS)
    .refine((q) => new Set(q.map((x) => x.key)).size === q.length, m("Two questions are kept under the same name.")),
  ask: z.string().trim().max(120).optional(),
  result: z.string().trim().max(120).optional(),
});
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
  teaser: z.string().trim().max(40).optional(),
  quiz: quiz.nullable().optional(),
  wheel: z
    .object({
      game: z.enum(GAMES).optional(),
      prizes: z
        .array(z.object({ label: z.string().trim().min(1, m("Name every prize.")).max(40), code: z.string().trim().max(60).optional(), weight: z.number().int().min(0).max(100) }))
        .min(2, m("There must be at least two prizes."))
        .max(MAX_PRIZES)
        .refine((p) => p.some((x) => x.weight > 0), m("At least one prize needs a chance above 0.")),
    })
    .nullable()
    .optional(),
})
  .refine((c) => !c.askPhone || (!!c.phoneNote && !!c.phoneChannels?.length), NOTE_MISSING)
  .refine((c) => !c.wheel || !c.quiz, m("Choose either prizes or a quiz, not both."));
const empty = (v: unknown) => (v === null || (typeof v === "string" && !v.trim()) ? undefined : v);
const amount = z.preprocess(empty, z.number().min(0).max(10_000_000).optional());
const who = z
  .object({
    visitor: z.preprocess(empty, z.enum(["new", "returning"]).optional()),
    device: z.preprocess(empty, z.enum(["phone", "computer"]).optional()),
    source: z.preprocess(empty, z.string().trim().max(100).optional()),
    cartMin: amount,
    cartMax: amount,
    countries: z.array(z.string().trim().toUpperCase().refine((c) => COUNTRIES.includes(c), m("Choose countries from the list."))).max(60).transform((c) => (c.length ? [...new Set(c)] : undefined)).optional(),
  })
  .refine((w) => w.cartMin === undefined || w.cartMax === undefined || w.cartMin <= w.cartMax, m("The highest cart value is below the lowest."))
  .transform((w) => Object.fromEntries(Object.entries(w).filter(([, v]) => v !== undefined)) as FormWho)
  .transform((w) => (Object.keys(w).length ? w : undefined));
const trigger = z.object({
  when: z.enum(["delay", "scroll", "exit"]),
  seconds: z.number().int().min(0).max(600),
  percent: z.number().int().min(1).max(100),
  /** Empty means every page. Otherwise the page address must contain this text; * matches anything. */
  pages: z.string().trim().max(200),
  againAfterDays: z.number().int().min(0).max(365),
  who: who.optional(),
});
const tagList = z.array(z.string().trim().min(1).max(50)).max(20);

export const defaultContent = (): FormContent => ({
  heading: m("Join our letter"),
  text: m("New arrivals and offers, about twice a month. Unsubscribe any time."),
  button: m("Subscribe"),
  success: THANKS.list.confirm,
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
  success: THANKS.stock.confirm,
});
export const defaultTrigger = (): FormTrigger => ({ when: "delay", seconds: 5, percent: 50, pages: "", againAfterDays: 14 });

/** The words of a design in the customers' language. */
function worded(c: FormDesign["content"], tc: (s: string) => string): Partial<FormContent> {
  const said = (["heading", "text", "button", "success", "teaser", "phoneNote", "stepHeading"] as const).flatMap((k) => (c[k] ? [[k, tc(c[k])]] : []));
  return {
    ...c,
    ...Object.fromEntries(said),
    ...(c.wheel ? { wheel: { ...c.wheel, prizes: c.wheel.prizes.map((p) => ({ ...p, label: tc(p.label) })) } } : {}),
    ...(c.quiz ? { quiz: { ask: tc(c.quiz.ask ?? ""), result: tc(c.quiz.result ?? ""), questions: c.quiz.questions.map((q) => ({ ...q, text: tc(q.text), options: q.options.map((o) => ({ ...o, label: tc(o.label) })) })) } } : {}),
  };
}

/** A new draft: empty of one kind, or one of the ready designs, which bring their own kind. */
export async function createForm(input: { name: string; kind?: FormKind; design?: string }): Promise<Form> {
  const design = input.design ? findDesign(input.design) : undefined;
  if (input.design && !design) throw new Error(m("This design is not there. Choose one from the list."));
  const kind = z.enum(FORM_KINDS).parse(design?.kind ?? input.kind);
  // The words a new form starts with are for the shop's customers, in their language. The owner changes them as they like.
  const tc = await customerT();
  const base = kind === "stock" ? stockContent() : defaultContent();
  const words = { ...base, heading: tc(base.heading), text: tc(base.text), button: tc(base.button), success: tc(base.success), ...(design ? worded(design.content, tc) : {}) };
  const [row] = await db
    .insert(forms)
    .values({ name: input.name.trim().slice(0, 120) || "Untitled form", kind, content: words, trigger: { ...defaultTrigger(), ...design?.trigger } })
    .returning();
  return row;
}

export async function getForm(id: string): Promise<Form | null> {
  const [row] = await db.select().from(forms).where(eq(forms.id, id));
  return row ?? null;
}

export const listForms = (): Promise<Form[]> => db.select().from(forms).orderBy(desc(forms.createdAt));
export const listLiveForms = (): Promise<Form[]> => db.select().from(forms).where(eq(forms.status, "live")).orderBy(forms.createdAt);

/** The thank-you words a form starts with, in every language a shop's customers can have. */
export const knownThanks = () =>
  LOCALES.flatMap((locale) => {
    const t = makeT(locale, customerCatalog(locale));
    return Object.values(THANKS).map((x) => ({ confirm: t(x.confirm), done: t(x.done) }));
  });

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
  if ((current.kind === "bar" || current.kind === "stock") && [set.content, set.contentB].some((c) => c?.wheel || c?.quiz)) throw new Error(m("Prizes and quizzes fit only in a popup, a slide-in or a form on the page."));
  if (patch.trigger !== undefined) set.trigger = trigger.parse(patch.trigger);
  if (patch.tags !== undefined) set.tags = [...new Set(tagList.parse(patch.tags))];
  if (patch.confirm !== undefined) set.confirm = !!patch.confirm;
  // Nobody is told to look in their inbox when no email comes, and the other way round.
  if (set.confirm !== undefined && set.confirm !== current.confirm) {
    const known = knownThanks();
    set.content = withThanks(set.content ?? current.content, set.confirm, known);
    const b = set.contentB === undefined ? current.contentB : set.contentB;
    if (b) set.contentB = withThanks(b, set.confirm, known);
  }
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

/** When a form shows, as the browser needs it: countries become the time zones it can compare its own with. */
export function publicTrigger({ who, ...rest }: FormTrigger) {
  if (!who) return rest;
  const { countries, ...more } = who;
  return { ...rest, who: { ...more, ...(countries ? { zones: zonesOf(countries) } : {}) } };
}

/** What the script needs to show a form. Nothing else about the form leaves the app. */
export const publicForm = (f: Form) => ({ id: f.id, kind: f.kind, content: publicContent(f.content), ...(f.contentB ? { contentB: publicContent(f.contentB) } : {}), trigger: publicTrigger(f.trigger) });
