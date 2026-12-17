// Designs to start an email from, and ready sections to put in one. Used in the browser too, so nothing here may touch the database.
import type { Block } from "./blocks";
import type { ThemePatch } from "./theme";
import { m } from "@/lib/i18n/translate";

export type Template = { id: string; name: string; blocks: Block[]; styles: ThemePatch | null };
export type Section = { id: string; name: string; blocks: Block[] };

/** The first-name field, kept out of the marked sentence: the editor translates these when the owner picks one. */
const hi = (text: string) => text.replace("{name}", "{{first_name|there}}");
const LINK = "https://example.com";
const SOFT = "#f3f5f8";

type Align = "left" | "center";
const head = (id: string, text: string, more: { align?: Align; size?: "s" | "l" } = {}) => ({ id, type: "heading", text, align: "left", ...more }) as Block;
const text = (id: string, words: string, more: object = {}) => ({ id, type: "text", text: words, ...more }) as Block;
/** A place for a picture. Left out of the email for as long as it is empty. */
const picture = (id: string) => ({ id, type: "image", src: "", alt: "" }) as Block;
const button = (id: string, label: string, more: object = {}) => ({ id, type: "button", label, href: LINK, ...more }) as Block;
const line = (id: string) => ({ id, type: "divider" }) as Block;
const columns = (id: string, list: Block[][], more: object = {}) => ({ id, type: "columns", columns: list, ...more }) as Block;
const CENTRE = { style: { align: "center" } };

const SAY = m("Say what it is in a sentence or two.");

/** Layouts to start from. The owner's own come first in the list. */
export const STARTERS: Template[] = [
  {
    id: "starter:letter",
    name: m("Letter"),
    styles: null,
    blocks: [head("h", m("What is new this month")), text("t", hi(m("Hi {name},\n\nOpen with the one thing you want people to know.\n\nThen say why it matters to them."))), button("b", m("Read more")), line("d"), text("e", m("Thanks for reading. Just reply if you have a question."))],
  },
  {
    id: "starter:monthly",
    name: m("Monthly news"),
    styles: null,
    blocks: [
      picture("p"),
      head("h", m("This month in short"), { size: "l" }),
      text("t", hi(m("Hi {name}, here is what happened and what comes next."))),
      line("d1"),
      columns("c1", [[picture("a1")], [head("a2", m("The main story"), { size: "s" }), text("a3", SAY), button("a4", m("Read more"), { size: "s", style: { align: "left" } })]], { wide: "right" }),
      columns("c2", [[picture("b1")], [head("b2", m("Also worth a look"), { size: "s" }), text("b3", SAY), button("b4", m("Read more"), { size: "s", style: { align: "left" } })]], { wide: "right" }),
      line("d2"),
      text("e", m("Thanks for reading. Just reply if you have a question.")),
    ],
  },
  {
    id: "starter:announcement",
    name: m("Announcement"),
    styles: null,
    blocks: [picture("p"), head("h", m("We have something new"), { align: "center", size: "l" }), text("t", m("Say in two sentences what it is and who it is for."), CENTRE), button("b", m("Take a look"), { size: "l" })],
  },
  {
    id: "starter:event",
    name: m("Event invitation"),
    styles: null,
    blocks: [
      head("h", m("You are invited"), { align: "center", size: "l" }),
      text("t", hi(m("Hi {name}, we would love to see you there.")), CENTRE),
      picture("p"),
      columns("c", [[head("a1", m("When"), { size: "s" }), text("a2", m("Day, date and time"))], [head("b1", m("Where"), { size: "s" }), text("b2", m("Place and address, or a link to join"))]], { style: { background: SOFT } }),
      button("b", m("Save my place"), { size: "l", wide: true }),
    ],
  },
  {
    id: "starter:reading",
    name: m("Reading list"),
    styles: null,
    blocks: [
      head("h", m("Three things worth reading")),
      text("t", m("A line about why you chose them.")),
      line("d1"),
      head("a1", m("The first one"), { size: "s" }),
      text("a2", SAY),
      button("a3", m("Read it"), { size: "s", style: { align: "left" } }),
      line("d2"),
      head("b1", m("The second one"), { size: "s" }),
      text("b2", SAY),
      button("b3", m("Read it"), { size: "s", style: { align: "left" } }),
      line("d3"),
      head("c1", m("The third one"), { size: "s" }),
      text("c2", SAY),
      button("c3", m("Read it"), { size: "s", style: { align: "left" } }),
    ],
  },
  {
    id: "starter:story",
    name: m("One story"),
    styles: null,
    blocks: [
      head("h", m("Start with a good title"), { align: "center", size: "l" }),
      picture("p"),
      text("t", m("Tell it the way you would tell a friend. One thought per paragraph.\n\nPut the part people should remember in the box below.")),
      text("q", m("“The one sentence you want them to keep.”"), { style: { align: "center", background: SOFT, pad: "l" } }),
      text("e", m("Then close the story, and say what they can do next.")),
      button("b", m("Read the whole story")),
    ],
  },
  {
    id: "starter:offer",
    name: m("Offer"),
    styles: null,
    blocks: [head("h", m("20% off until Sunday"), { align: "center" }), text("t", hi(m("Hi {name}, this week only, everything costs less.")), CENTRE), button("b", m("See the offer"))],
  },
  {
    id: "starter:two",
    name: m("Two columns"),
    styles: null,
    blocks: [
      head("h", m("Two things for you"), { align: "center" }),
      columns("c", [
        [head("a1", m("First")), text("a2", SAY), button("a3", m("See it"))],
        [head("b1", m("Second")), text("b2", SAY), button("b3", m("See it"))],
      ]),
    ],
  },
];

/** Several blocks put in at once. After that they are blocks like any other. */
export const SECTIONS: Section[] = [
  { id: "opening", name: m("Opening picture"), blocks: [picture("p"), head("h", m("Say the main thing here"), { align: "center", size: "l" }), text("t", m("One or two sentences that make people read on."), CENTRE), button("b", m("Read more"))] },
  { id: "beside", name: m("Picture beside text"), blocks: [columns("c", [[picture("p")], [head("h", m("A short title"), { size: "s" }), text("t", SAY), button("b", m("Read more"), { size: "s", style: { align: "left" } })]])] },
  {
    id: "news",
    name: m("Three short items"),
    blocks: [columns("c", [1, 2, 3].map((n) => [picture(`p${n}`), head(`h${n}`, m("A short title"), { size: "s" }), text(`t${n}`, m("A sentence about it."))]))],
  },
  { id: "quote", name: m("Quote"), blocks: [text("q", m("“What someone said about you, in their own words.”\n\nTheir name"), { style: { align: "center", background: SOFT, pad: "l" } })] },
  {
    id: "event",
    name: m("Event details"),
    blocks: [columns("c", [[head("a1", m("When"), { size: "s" }), text("a2", m("Day, date and time"))], [head("b1", m("Where"), { size: "s" }), text("b2", m("Place and address, or a link to join"))]], { style: { background: SOFT } }), button("b", m("Save my place"), { wide: true })],
  },
];
