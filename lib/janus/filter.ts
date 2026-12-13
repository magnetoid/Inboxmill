// A filter from a sentence: Janus writes it, the owner reads it in the editor and saves it. Nothing is saved here.
import { randomUUID } from "node:crypto";
import { FILTER_HELP } from "@/lib/contacts/filter-help";
import { checkRefs, filterOptions, type FilterOptions } from "@/lib/contacts/filter-refs";
import { parseFilter } from "@/lib/contacts/filter-schema";
import type { Filter } from "@/lib/contacts/filter-types";
import { getShop } from "@/lib/shop/connection";
import { m } from "@/lib/i18n/translate";
import { replyText } from "./chat";
import { janusCredentials } from "./settings";

const MAX_TEXT = 1000;
const TIMEOUT_MS = 90_000;
const NOT_UNDERSTOOD = m("Janus could not turn that into a filter. Say it another way, or pick the conditions yourself.");

const instructions = (o: FilterOptions, currency: string | null) =>
  "You turn the description of a group of contacts into a filter for Inboxmill, an email app for online shops. Answer with the JSON of the filter and nothing else. Do not use tools, and change nothing anywhere. " +
  "Use only the conditions below, and only tags, categories, events and ids from the lists. If something in the description cannot be asked, leave the whole answer empty rather than guess.\n\n" +
  `${FILTER_HELP}\n\nToday is ${new Date().toISOString().slice(0, 10)}.${currency ? ` The shop's currency is ${currency}.` : ""} In use in this shop:\n` +
  JSON.stringify({ tags: o.tags.slice(0, 300), fields: o.fields.slice(0, 100), categories: o.categories.slice(0, 300), events: o.events, forms: o.forms, saved_filters: o.segments, products: o.products, countries: o.countries });

/** The first JSON object in what Janus said, with or without words and a code fence around it. */
function jsonIn(text: string): unknown {
  const [from, to] = [text.indexOf("{"), text.lastIndexOf("}")];
  if (from < 0 || to < from) return null;
  try {
    return JSON.parse(text.slice(from, to + 1));
  } catch {
    return null;
  }
}

export async function filterFromWords(raw: string): Promise<{ ok: true; filter: Filter } | { ok: false; error: string }> {
  const words = String(raw ?? "").trim();
  if (!words) return { ok: false, error: m("Describe who you want first.") };
  if (words.length > MAX_TEXT) return { ok: false, error: m("That description is too long. Keep it under 1,000 characters.") };
  const janus = await janusCredentials();
  if (!janus) return { ok: false, error: m("Janus is not connected yet. Connect it in Settings.") };
  const [options, shop] = await Promise.all([filterOptions({ products: 200 }), getShop()]);
  const messages = [
    { role: "system", content: instructions(options, shop?.currency ?? null) },
    { role: "user", content: words },
  ];
  // A conversation of its own: the owner's chat does not see it.
  const session = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    let said = "";
    try {
      const answer = await fetch(`${janus.url}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${janus.apiKey}`, "Content-Type": "application/json", "X-Janus-Session-Id": session },
        body: JSON.stringify({ model: "janus-agent", stream: true, messages }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (answer.status === 401 || answer.status === 403) return { ok: false, error: m("Janus did not accept the key. Check the key in Settings.") };
      if (!answer.ok || !answer.body) return { ok: false, error: m("Janus did not answer. Try again in a moment.") };
      for await (const piece of replyText(answer.body)) said += piece;
    } catch {
      return { ok: false, error: m("Janus did not answer. Try again in a moment.") };
    }
    let wrong = "That is not a filter in the format above.";
    try {
      const { filter, problems } = await checkRefs(parseFilter(jsonIn(said)), options);
      if (!problems.length && filter.conditions.length) return { ok: true, filter };
      wrong = problems.join(" ") || "That filter has no conditions: it is everyone.";
    } catch {}
    messages.push({ role: "assistant", content: said.slice(0, 4000) || "(nothing)" }, { role: "user", content: `${wrong} Answer again, with only the corrected JSON.` });
  }
  return { ok: false, error: NOT_UNDERSTOOD };
}
