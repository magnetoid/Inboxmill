// Checks that the app's text is ready for every language. Run: pnpm exec tsx scripts/check-i18n.ts [path prefix ...]
// With prefixes, only problems in files under them are shown (the catalogs are always checked as a whole).
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { IntlMessageFormat } from "intl-messageformat";
import { TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";
import { parse } from "@formatjs/icu-messageformat-parser";

const ROOT = path.resolve(__dirname, "..");
/** Where the app's text lives. Agents' tools, the REST API and webhooks stay English. */
const SCAN = ["app", "components", "lib", "emails"];
const SKIP = [/^app\/api\/v1\//, /^app\/api\/mcp\//, /^lib\/mcp\//, /^lib\/api\//, /^lib\/i18n\//, /\.test\.tsx?$/];
/** Words in JSX that are names, not English. */
const NAMES = new Set(["Inboxmill", "Janus", "Zernio", "Shopify", "WooCommerce", "Vendure", "Medusa", "Meta", "Google", "Twilio", "SMS", "WhatsApp", "MCP", "API", "URL", "CSV", "HTML", "SMTP", "DNS", "SPF", "DKIM", "DMARC", "A", "B", "AM", "PM", "Postmark", "Resend", "Mailgun", "SendGrid", "Amazon", "SES", "Facebook", "Instagram", "LinkedIn", "TikTok", "YouTube", "Pinterest", "Threads", "Bluesky", "X", "Reddit", "Telegram", "Snapchat", "OK", "ID", "UTC", "GMT", "VAT", "EUR", "USD", "Ads"]);
const TEXT_ATTRS = new Set(["placeholder", "title", "aria-label", "alt"]);

export type Problem = { file: string; line: number; text: string; why: string };

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const englishy = (s: string) => /[A-Za-z]{2,}/.test(s) && s.split(/[^A-Za-z]+/).filter((w) => w.length > 1).some((w) => !NAMES.has(w));

/** A string that ends up on screen as it is: inside {…} in JSX, perhaps through ?:, && or ||, but not as an argument or a prop of an element. */
function shownInJsx(n: ts.Node): boolean {
  let at: ts.Node = n;
  for (;;) {
    const up = at.parent;
    if (!up) return false;
    if (ts.isParenthesizedExpression(up) || (ts.isConditionalExpression(up) && up.condition !== at)) at = up;
    else if (ts.isBinaryExpression(up) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(up.operatorToken.kind) && up.right === at) at = up;
    else if (ts.isBinaryExpression(up) && up.operatorToken.kind === ts.SyntaxKind.PlusToken) at = up;
    else return ts.isJsxExpression(up) && !ts.isJsxAttribute(up.parent);
  }
}

/** Every text the code hands to t(), t.rich() or m(), and the text left bare. */
export function scan(): { sources: Map<string, { file: string; line: number }>; problems: Problem[] } {
  const sources = new Map<string, { file: string; line: number }>();
  const problems: Problem[] = [];
  for (const base of SCAN) {
    let all: string[] = [];
    try {
      all = files(path.join(ROOT, base));
    } catch {
      continue;
    }
    for (const full of all) {
      const rel = path.relative(ROOT, full);
      if (SKIP.some((r) => r.test(rel))) continue;
      const code = readFileSync(full, "utf8");
      const src = ts.createSourceFile(rel, code, ts.ScriptTarget.Latest, true, rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const lineOf = (n: ts.Node) => src.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      if (code.includes("en-IE") && rel !== "lib/format.ts" && rel !== "lib/i18n/locales.ts") problems.push({ file: rel, line: 1, text: "en-IE", why: "use lib/format.ts" });
      const visit = (n: ts.Node) => {
        if (ts.isCallExpression(n)) {
          const callee = n.expression.getText(src);
          if (/^(t|tc|t\.rich|tc\.rich|m)$/.test(callee) || /\b(t|tc)\.rich$/.test(callee)) {
            const arg = n.arguments[0];
            if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
              if (!sources.has(arg.text)) sources.set(arg.text, { file: rel, line: lineOf(arg) });
            } else if (arg && ts.isTemplateExpression(arg)) {
              problems.push({ file: rel, line: lineOf(arg), text: arg.getText(src).slice(0, 80), why: "a template with ${…} cannot be translated: use {name} and values" });
            }
          }
        }
        if (rel.endsWith(".tsx")) {
          if (ts.isJsxText(n) && englishy(n.text)) problems.push({ file: rel, line: lineOf(n), text: n.text.trim().slice(0, 80), why: "bare English in JSX" });
          if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) && shownInJsx(n)) {
            const text = ts.isTemplateExpression(n) ? n.getText(src) : n.text;
            if (englishy(text.replace(/\$\{[^}]*\}/g, " "))) problems.push({ file: rel, line: lineOf(n), text: text.slice(0, 80), why: "bare English in JSX" });
          }
          if (ts.isJsxAttribute(n) && TEXT_ATTRS.has(n.name.getText(src)) && n.initializer) {
            const init = n.initializer;
            const lit = ts.isStringLiteral(init) ? init : ts.isJsxExpression(init) && init.expression && (ts.isStringLiteral(init.expression) || ts.isNoSubstitutionTemplateLiteral(init.expression)) ? init.expression : null;
            if (lit && englishy(lit.text)) problems.push({ file: rel, line: lineOf(n), text: lit.text.slice(0, 80), why: `bare English in ${n.name.getText(src)}` });
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(src);
    }
  }
  return { sources, problems };
}

type Shape = { args: Set<string>; tags: Set<string>; plurals: Map<string, Set<string>> };
function shape(els: MessageFormatElement[], out: Shape = { args: new Set(), tags: new Set(), plurals: new Map() }): Shape {
  for (const e of els) {
    if (e.type === TYPE.argument || e.type === TYPE.number || e.type === TYPE.date || e.type === TYPE.time) out.args.add(e.value);
    if (e.type === TYPE.tag) {
      out.tags.add(e.value);
      shape(e.children, out);
    }
    if (e.type === TYPE.plural || e.type === TYPE.select) {
      out.args.add(e.value);
      if (e.type === TYPE.plural) out.plurals.set(e.value, new Set(Object.keys(e.options)));
      for (const o of Object.values(e.options)) shape(o.value, out);
    }
  }
  return out;
}
const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/** Catalog problems: missing, left over, broken or not matching the English. */
export function checkCatalogs(sources: Map<string, { file: string; line: number }>, catalogs: Record<"sr" | "de", Record<string, Record<string, string>>>): Problem[] {
  const problems: Problem[] = [];
  for (const [english, at] of sources) {
    let want: Shape;
    try {
      want = shape(parse(english.replace(/##[a-z]+$/, ""), { ignoreTag: false }));
    } catch (e) {
      problems.push({ ...at, text: english, why: `the English does not parse: ${(e as Error).message}` });
      continue;
    }
    for (const locale of ["sr", "de"] as const) {
      const hits = Object.entries(catalogs[locale]).filter(([, c]) => english in c);
      if (!hits.length) {
        problems.push({ ...at, text: english, why: `no ${locale} translation` });
        continue;
      }
      // Every area but "customer" ends up in one list, where a second translation would quietly replace the first.
      const [first, ...rest] = hits.filter(([area]) => area !== "customer");
      const other = rest.find(([, c]) => c[english] !== first[1][english]);
      if (other) problems.push({ ...at, text: english, why: `${locale}: ${first[0]} and ${other[0]} translate it differently` });
      for (const [area, c] of hits) {
        const text = c[english];
        try {
          new IntlMessageFormat(text, locale);
          const got = shape(parse(text, { ignoreTag: false }));
          if (!same(got.args, want.args)) problems.push({ ...at, text: english, why: `${locale}/${area}: placeholders {${[...got.args]}} instead of {${[...want.args]}}` });
          if (!same(got.tags, want.tags)) problems.push({ ...at, text: english, why: `${locale}/${area}: tags <${[...got.tags]}> instead of <${[...want.tags]}>` });
          if (locale === "sr") for (const [name, opts] of got.plurals) if (!opts.has("few") && !opts.has("=1") && opts.has("one")) problems.push({ ...at, text: english, why: `sr/${area}: plural {${name}} needs few` });
        } catch (e) {
          problems.push({ ...at, text: english, why: `${locale}/${area}: does not parse: ${(e as Error).message}` });
        }
      }
    }
  }
  for (const locale of ["sr", "de"] as const)
    for (const [area, c] of Object.entries(catalogs[locale])) for (const english of Object.keys(c)) if (!sources.has(english)) problems.push({ file: `messages/${locale}/${area}.json`, line: 0, text: english, why: "no longer in the code" });
  return problems;
}

export function readCatalogs(): Record<"sr" | "de", Record<string, Record<string, string>>> {
  const out = { sr: {}, de: {} } as Record<"sr" | "de", Record<string, Record<string, string>>>;
  for (const locale of ["sr", "de"] as const)
    for (const name of readdirSync(path.join(ROOT, "messages", locale))) if (name.endsWith(".json")) out[locale][name.slice(0, -5)] = JSON.parse(readFileSync(path.join(ROOT, "messages", locale, name), "utf8"));
  return out;
}

if (require.main === module) {
  const only = process.argv.slice(2);
  const { sources, problems } = scan();
  const all = [...problems, ...checkCatalogs(sources, readCatalogs())].filter((p) => !only.length || only.some((o) => p.file.startsWith(o)));
  for (const p of all) console.log(`${p.file}:${p.line}  ${p.why}  ${JSON.stringify(p.text)}`);
  console.log(`${all.length} problems, ${sources.size} texts`);
  process.exit(all.length ? 1 : 0);
}
