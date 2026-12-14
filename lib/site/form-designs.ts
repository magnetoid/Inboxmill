// Forms to start from, ready to change. Safe to import in browser code (no database imports).
// The words are for the shop's customers: `createForm` puts them in the customers' language.
import type { FormContent, FormTrigger, forms } from "@/db/schema";
import { m } from "@/lib/i18n/translate";

type Kind = (typeof forms.$inferSelect)["kind"];
export type FormDesign = { id: string; name: string; /** When to use it, for the owner. */ about: string; kind: Kind; content: Partial<FormContent> & Pick<FormContent, "heading" | "background" | "ink" | "accent">; trigger?: Partial<FormTrigger> };

export const PHONE_NOTE = m("By giving your number you agree to get offers by text message. Reply STOP to stop.");
export const START_PRIZES = [
  { label: m("10% off"), code: "", weight: 3 },
  { label: m("Free shipping"), code: "", weight: 5 },
  { label: m("No luck today"), code: "", weight: 2 },
];
export const START_QUIZ = {
  questions: [{ key: "taste", text: m("What are you looking for?"), options: [{ label: m("Something for myself") }, { label: m("A present") }] }],
  ask: m("Your answer is ready. Where can we write to you?"),
  result: m("Picked for you"),
};

export const FORM_DESIGNS: readonly FormDesign[] = [
  {
    id: "welcome_offer",
    name: m("Welcome offer"),
    about: m("A discount for a first order. Send the code from your welcome flow."),
    kind: "popup",
    content: { heading: m("10% off your first order"), text: m("Leave your email and we send you the code. Unsubscribe any time."), button: m("Send me the code"), teaser: m("10% off"), background: "#fff6e5", ink: "#3b2410", accent: "#b4420f" },
    trigger: { seconds: 8, who: { visitor: "new" } },
  },
  {
    id: "before_leaving",
    name: m("Before they leave"),
    about: m("Shows when somebody with a filled cart is about to go."),
    kind: "popup",
    content: { heading: m("Before you go"), text: m("Leave your email and hear first about offers on what you looked at."), background: "#14213d", ink: "#ffffff", accent: "#2f5bea" },
    trigger: { when: "exit", againAfterDays: 7, who: { cartMin: 1 } },
  },
  {
    id: "wheel",
    name: m("Prize wheel"),
    about: m("Everyone who signs up spins once. Set your prizes, codes and chances."),
    kind: "popup",
    content: { heading: m("Spin for a treat"), text: m("One spin for everyone who joins our letter."), button: m("Spin"), teaser: m("Spin and win"), background: "#fdf2f8", ink: "#4a1034", accent: "#be185d", wheel: { game: "wheel", prizes: START_PRIZES } },
    trigger: { seconds: 10, who: { visitor: "new" } },
  },
  {
    id: "scratch",
    name: m("Scratch card"),
    about: m("The prize is under a silver layer. Good on phones."),
    kind: "popup",
    content: { heading: m("Scratch and see"), text: m("There is something under here for everyone who joins our letter."), button: m("Get my card"), teaser: m("Your scratch card"), background: "#ecfdf5", ink: "#064e3b", accent: "#047857", wheel: { game: "scratch", prizes: START_PRIZES } },
    trigger: { seconds: 10, who: { visitor: "new" } },
  },
  {
    id: "gift",
    name: m("Gift boxes"),
    about: m("Visitors open one of three boxes. Fits holidays and birthdays."),
    kind: "popup",
    content: { heading: m("Pick a present"), text: m("Three boxes, and one is yours when you join our letter."), button: m("Show me the boxes"), teaser: m("A present for you"), background: "#7f1d1d", ink: "#fff7ed", accent: "#166534", wheel: { game: "gift", prizes: START_PRIZES } },
    trigger: { seconds: 10, who: { visitor: "new" } },
  },
  {
    id: "quiz",
    name: m("Product quiz"),
    about: m("A few questions, then the products that fit. Answers are kept with the contact."),
    kind: "popup",
    content: { heading: m("Find what suits you"), text: m("Answer a question or two and see what we would pick."), teaser: m("Find your match"), background: "#f5f3ff", ink: "#2e1065", accent: "#6d28d9", quiz: START_QUIZ },
    trigger: { seconds: 12 },
  },
  {
    id: "readers",
    name: m("For readers"),
    about: m("Slides into the corner once somebody has read half the page."),
    kind: "slide_in",
    content: { heading: m("Enjoying this?"), text: m("Get the next one by email, about twice a month."), background: "#ffffff", ink: "#1f2937", accent: "#0f766e" },
    trigger: { when: "scroll", percent: 50 },
  },
  {
    id: "texts",
    name: m("Email and phone"),
    about: m("Asks for the email first, then for a number you may text."),
    kind: "popup",
    content: { heading: m("Hear it first"), text: m("New arrivals and offers before everyone else."), askPhone: true, phoneNote: PHONE_NOTE, phoneChannels: ["sms"], steps: true, stepHeading: m("Want it by text too?"), background: "#eff6ff", ink: "#172554", accent: "#1d4ed8" },
  },
  {
    id: "strip",
    name: m("Quiet strip"),
    about: m("A line along the bottom that covers nothing."),
    kind: "bar",
    content: { heading: m("News and offers by email"), text: m("About twice a month."), background: "#1f2937", ink: "#f9fafb", accent: "#b45309" },
    trigger: { seconds: 3 },
  },
  {
    id: "footer",
    name: m("In the footer"),
    about: m("Part of the page itself, always there for whoever looks for it."),
    kind: "embedded",
    content: { heading: m("Join our letter"), askFirstName: true, background: "#f8fafc", ink: "#0f172a", accent: "#334155" },
  },
];
export const findDesign = (id: string): FormDesign | undefined => FORM_DESIGNS.find((d) => d.id === id);
