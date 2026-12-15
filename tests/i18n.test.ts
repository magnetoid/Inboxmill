// The languages: the translate function, formats, the browser's choice, and that every text has its translations.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { makeT, m } from "@/lib/i18n/translate";
import { fromAcceptLanguage } from "@/lib/i18n/locales";
import { formatFor } from "@/lib/format";
import { checkCatalogs, readCatalogs, scan } from "@/scripts/check-i18n";
import { catalogFor, customerCatalog } from "@/lib/i18n/server";

describe("languages", () => {
  const people = "{n, plural, one {# person} other {# people}}";
  const sr = makeT("sr", { [people]: "{n, plural, one {# osoba} few {# osobe} other {# osoba}}", Save: "Sačuvaj", "Read <a>the guide</a>.": "Pročitaj <a>uputstvo</a>." });

  it("translates, counts in each language's plural forms, and falls back to English", () => {
    const en = makeT("en", {});
    expect([1, 2, 5].map((n) => en(people, { n }))).toEqual(["1 person", "2 people", "5 people"]);
    expect([1, 2, 5, 21, 22, 11].map((n) => sr(people, { n }))).toEqual(["1 osoba", "2 osobe", "5 osoba", "21 osoba", "22 osobe", "11 osoba"]);
    expect(sr("Save")).toBe("Sačuvaj");
    expect(sr("Not translated yet, {name}.", { name: "Ana" })).toBe("Not translated yet, Ana.");
    // Text that is already in the reader's language, or not a message at all, comes back as it was.
    expect(sr("Sačuvaj")).toBe("Sačuvaj");
    expect(sr("A { broken message")).toBe("A { broken message");
    expect(m("Marked")).toBe("Marked");
    expect(renderToStaticMarkup(createElement("p", null, sr.rich("Read <a>the guide</a>.", { a: (c) => createElement("a", { href: "/g" }, c) })))).toBe('<p>Pročitaj <a href="/g">uputstvo</a>.</p>');
  });

  it("keeps two meanings of one English word apart", () => {
    const both = makeT("sr", { Open: "Otvori", "Open##state": "Otvoreno" });
    expect([both("Open"), both("Open##state")]).toEqual(["Otvori", "Otvoreno"]);
    // The mark is for translators: nobody reads it, translated or not.
    expect([makeT("en", {})("Open##state"), makeT("de", {})("Open##state")]).toEqual(["Open", "Open"]);
    // What an owner wrote is not a mark.
    expect(makeT("en", {})("Sale ##1 of 2")).toBe("Sale ##1 of 2");
  });

  it("speaks to the owner and to customers each in their own way", () => {
    expect([catalogFor("sr").Unsubscribe, customerCatalog("sr").Unsubscribe]).toEqual(["Odjavi", "Odjavite se"]);
    expect([catalogFor("de")["Enter a valid email address."], customerCatalog("de")["Enter a valid email address."]]).toEqual(["Gib eine gültige E-Mail-Adresse ein.", "Geben Sie eine gültige E-Mail-Adresse ein."]);
    expect([catalogFor("en"), customerCatalog("en")]).toEqual([{}, {}]);
  });

  it("finds a word that two areas of the app translate differently", () => {
    const at = { file: "x.tsx", line: 1 };
    const said = (audience: string, customer: string) => {
      const c = { audience: { Open: "Otvori" }, social: { Open: audience }, customer: { Open: customer } };
      return checkCatalogs(new Map([["Open", at]]), { sr: c, de: c }).map((p) => p.why);
    };
    expect(said("Otvori", "Otvorite")).toEqual([]);
    expect(said("Otvoreno", "Otvorite")).toEqual(["sr: audience and social translate it differently", "de: audience and social translate it differently"]);
  });

  it("formats numbers, money and dates for the reader", () => {
    const d = new Date(Date.UTC(2026, 11, 11, 9, 5));
    const [en, srf, de] = (["en", "sr", "de"] as const).map(formatFor);
    expect([en.number(1234567.5), srf.number(1234567.5), de.number(1234567.5)]).toEqual(["1,234,567.5", "1.234.567,5", "1.234.567,5"]);
    expect(de.money(123456, "EUR").replace(/\s/g, " ")).toBe("1.234,56 €");
    expect(en.money(123456, "EUR")).toBe("€1,234.56");
    expect(en.money(100, "NOPE")).toBe("1.00 NOPE");
    expect(en.percent(0.1234)).toBe("12.3%");
    expect(en.date(d, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })).toBe("11 Dec 2026");
    expect(de.date(d, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })).toBe("11. Dez. 2026");
    expect(srf.date(d, { day: "numeric", month: "long", timeZone: "UTC" })).toBe("11. decembar");
    expect(en.relative(new Date(Date.now() - 3 * 86_400_000))).toBe("3 days ago");
  });

  it("follows the browser when nobody chose", () => {
    expect(fromAcceptLanguage("de-AT,de;q=0.9,en;q=0.8")).toBe("de");
    expect(fromAcceptLanguage("sr-Cyrl-RS,sr;q=0.9")).toBe("sr");
    expect(fromAcceptLanguage("hr-HR,en;q=0.5")).toBe("sr");
    expect(fromAcceptLanguage("fr-FR,en;q=0.2")).toBe("en");
    expect(fromAcceptLanguage("fr-FR")).toBe("en");
    expect(fromAcceptLanguage(null)).toBe("en");
  });

  it("has every text of the app in Serbian and German, with the same placeholders", () => {
    const { sources, problems } = scan();
    const all = [...problems, ...checkCatalogs(sources, readCatalogs())];
    expect(all.map((p) => `${p.file}:${p.line} ${p.why} ${JSON.stringify(p.text)}`)).toEqual([]);
  });
});
