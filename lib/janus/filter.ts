// A filter from a sentence: Janus writes it, the owner reads it in the editor and saves it. Nothing is saved here.
import { FILTER_HELP } from "@/lib/contacts/filter-help";
import { checkRefs, filterOptions, type FilterOptions } from "@/lib/contacts/filter-refs";
import { parseFilter } from "@/lib/contacts/filter-schema";
import type { Filter } from "@/lib/contacts/filter-types";
import { getShop } from "@/lib/shop/connection";
import { m } from "@/lib/i18n/translate";
import { askJanus, jsonIn } from "./once";
import { janusCredentials } from "./settings";

const MAX_TEXT = 1000;
const NOT_UNDERSTOOD = m("Janus could not turn that into a filter. Say it another way, or pick the conditions yourself.");

const instructions = (o: FilterOptions, currency: string | null) =>
  "You turn the description of a group of contacts into a filter for Inboxmill, an email app for online shops. Answer with the JSON of the filter and nothing else. Do not use tools, and change nothing anywhere. " +
  "Use only the conditions below, and only tags, categories, events and ids from the lists. If something in the description cannot be asked, leave the whole answer empty rather than guess.\n\n" +
  `${FILTER_HELP}\n\nToday is ${new Date().toISOString().slice(0, 10)}.${currency ? ` The shop's currency is ${currency}.` : ""} In use in this shop:\n` +
  JSON.stringify({ tags: o.tags.slice(0, 300), fields: o.fields.slice(0, 100), categories: o.categories.slice(0, 300), events: o.events, forms: o.forms, saved_filters: o.segments, products: o.products, countries: o.countries });

export async function filterFromWords(raw: string): Promise<{ ok: true; filter: Filter } | { ok: false; error: string }> {
  const words = String(raw ?? "").trim();
  if (!words) return { ok: false, error: m("Describe who you want first.") };
  if (words.length > MAX_TEXT) return { ok: false, error: m("That description is too long. Keep it under 1,000 characters.") };
  if (!(await janusCredentials())) return { ok: false, error: m("Janus is not connected yet. Connect it in Settings.") };
  const [options, shop] = await Promise.all([filterOptions({ products: 200 }), getShop()]);
  const r = await askJanus<Filter>(
    instructions(options, shop?.currency ?? null),
    words,
    async (said) => {
      try {
        const { filter, problems } = await checkRefs(parseFilter(jsonIn(said, "{")), options);
        if (!problems.length && filter.conditions.length) return { value: filter };
        return { wrong: problems.join(" ") || "That filter has no conditions: it is everyone." };
      } catch {
        return { wrong: "That is not a filter in the format above." };
      }
    },
    NOT_UNDERSTOOD,
  );
  return r.ok ? { ok: true, filter: r.value } : r;
}
