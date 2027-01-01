// Compares src/locales/*.json with the English texts in the source.
//
//   node scripts/locales.mjs          per language: what is missing, out of date or wrong
//   node scripts/locales.mjs --all    every missing text, not only the first few
//   node scripts/locales.mjs --fix    sorts the files and takes out entries no longer used, listing them
//   node scripts/locales.mjs --list   the English texts, as a language file with every translation empty
//
// Fails for broken files, wrong values and missing plural forms. A missing text shows in English and only gets printed.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOCALES = join(ROOT, "src", "locales");
const TAGS = { sr: "sr-Latn", pt: "pt-BR", zh: "zh-Hans" };

const files = (dir, wanted) =>
  readdirSync(dir, { recursive: true })
    .map((name) => join(dir, name))
    .filter((path) => wanted.test(path))
    .sort();

/** Order of the files: by the English text, the same on every computer. */
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------------
// The English texts

/** Key → { one: the text for a count of one or null, places: where it is used }. */
export function collect() {
  const texts = new Map();
  const add = (text, context, one, path, line) => {
    const key = context ? `${text} [[${context}]]` : text;
    const known = texts.get(key) ?? { one: null, places: [] };
    texts.set(key, { one: one ?? known.one, places: [...known.places, `${relative(ROOT, path).replaceAll("\\", "/")}:${line}`] });
  };
  for (const path of files(join(ROOT, "src"), /\.tsx?$/)) if (!/\.test\.tsx?$/.test(path)) fromWindow(path, add);
  for (const path of files(join(ROOT, "src-tauri", "src"), /\.rs$/)) fromRust(path, add);
  return new Map([...texts].sort(([a], [b]) => byText(a, b)));
}

/** Where the context stands in each function's arguments (src/texts.ts, src/richText.tsx). */
const CONTEXT_AT = { t: 2, tx: 3, msg: 1 };

function fromWindow(path, add) {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const literals = (node) => {
    if (node === undefined) return [];
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isConditionalExpression(node)) return [...literals(node.whenTrue), ...literals(node.whenFalse)];
    return [];
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const name = node.expression.text;
      const args = node.arguments;
      if (name === "tn") for (const text of literals(args[1])) add(text, undefined, literals(args[0])[0], path, line);
      else if (name in CONTEXT_AT) for (const text of literals(args[0])) if (text) add(text, literals(args[CONTEXT_AT[name]])[0], null, path, line);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const LITERAL = String.raw`"((?:[^"\\]|\\[\s\S])*)"`;
const RUST_TEXT = new RegExp(String.raw`\b(?:text|msg)!\s*[([]\s*${LITERAL}(?:\s*\|\s*${LITERAL})?(?:,\s*${LITERAL})?`, "g");
const unescape = (text) =>
  text
    .replace(/\\\r?\n\s*/g, "")
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/\\(.)/g, (_, c) => ({ n: "\n", t: "\t" })[c] ?? c);

/** text!("…"), text!("{n} hole" | "{n} holes") and msg!("…") outside the tests, which stand last in a file. */
function fromRust(path, add) {
  const source = readFileSync(path, "utf8").split(/^#\[cfg\(test\)\]\r?\nmod \w+ \{/m)[0];
  for (const match of source.matchAll(RUST_TEXT)) {
    const line = source.slice(0, match.index).split("\n").length;
    if (/^\s*\/\//.test(source.split("\n")[line - 1])) continue;
    const [first, second] = [match[1], match[2]].map((s) => (s === undefined ? undefined : unescape(s)));
    if (second === undefined) add(first, match[3], null, path, line);
    else add(second, undefined, first, path, line);
  }
}

// ---------------------------------------------------------------------------------------------
// One language against them

/** The values and tags of a text, sorted: "{file} {n} <b>". */
const marks = (text) => [...new Set(text.match(/\{\w+\}|<\/?\w+>/g) ?? [])].sort();

/** The plural forms whole numbers need, and those that stand for one number alone ("one" in German, not in Serbian). */
export function pluralForms(id) {
  const rules = new Intl.PluralRules(TAGS[id] ?? id);
  const numbers = new Map();
  for (let n = 0; n <= 1000; n++) numbers.set(rules.select(n), (numbers.get(rules.select(n)) ?? 0) + 1);
  // French counts 0 and 1 as one; "one" may leave out the number there too, as English does.
  return { needed: [...new Set([...numbers.keys(), "other"])], alone: [...numbers].filter(([, count]) => count <= 2).map(([form]) => form) };
}

/** What is wrong with one translation, or null. */
export function problemOf(key, one, entry, forms) {
  const text = key.replace(/ \[\[[^\]]*\]\]$/, "");
  const wanted = marks(text);
  const shown = typeof entry === "string" ? [["", entry]] : entry && typeof entry === "object" && !Array.isArray(entry) ? Object.entries(entry) : null;
  if (!shown) return "is neither a text nor plural forms";
  if (shown.some(([, form]) => typeof form !== "string" || form.trim() === "")) return "has an empty form";
  if (typeof entry === "object" || (one !== null && forms.needed.length > 1)) {
    const missing = forms.needed.filter((form) => typeof entry === "string" || !(form in entry));
    if (missing.length > 0) return `misses the plural forms ${missing.join(", ")}`;
  }
  const edges = (t) => [/^\s/.test(t), /\s$/.test(t)].join();
  for (const [form, translated] of shown) {
    // " near {places} mm" follows another text, so its first space counts. Chinese and Japanese may do without.
    if (edges(translated) !== edges(text) && !/[\u3000-\u9fff\uff00-\uffef]/.test(translated)) return "starts or ends with a space where the English does not, or the other way round";
    const has = marks(translated);
    const mayLeaveOut = forms.alone.includes(form) ? ["{n}"] : [];
    const lost = wanted.filter((m) => !has.includes(m) && !mayLeaveOut.includes(m));
    const extra = has.filter((m) => !wanted.includes(m));
    const where = form ? ` in "${form}"` : "";
    if (lost.length > 0) return `lost ${lost.join(" ")}${where}`;
    if (extra.length > 0) return `has ${extra.join(" ")}${where}, which the English does not`;
  }
  return null;
}

const wordsOf = (text) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/** How much of their words two texts share, 0 to 1. */
function likeness(a, b) {
  const [x, y] = [wordsOf(a), wordsOf(b)];
  const both = [...x].filter((w) => y.has(w)).length;
  return both / Math.max(1, x.size + y.size - both);
}

/** Compares a language's file, given as its text, with the English texts. */
export function check(id, json, texts) {
  const result = { wrong: [], missing: [], outOfDate: [], unused: [], entries: {} };
  try {
    result.entries = JSON.parse(json);
  } catch (e) {
    result.wrong.push(`the file cannot be read: ${e.message}`);
    return result;
  }
  if (typeof result.entries !== "object" || result.entries === null || Array.isArray(result.entries)) {
    result.entries = {};
    result.wrong.push("the file is not one object of texts");
    return result;
  }
  const forms = pluralForms(id);
  for (const [key, entry] of Object.entries(result.entries)) {
    if (!texts.has(key)) {
      result.unused.push(key);
      continue;
    }
    const problem = problemOf(key, texts.get(key).one, entry, forms);
    if (problem) result.wrong.push(`"${key}" ${problem}`);
  }
  for (const key of texts.keys()) {
    if (key in result.entries) continue;
    const [old, like] = result.unused.map((u) => [u, likeness(u, key)]).sort((a, b) => b[1] - a[1])[0] ?? [];
    if (like >= 0.5) result.outOfDate.push({ now: key, was: old });
    else result.missing.push(key);
  }
  return result;
}

const write = (entries) => `${JSON.stringify(Object.fromEntries(Object.entries(entries).sort(([a], [b]) => byText(a, b))), null, 2)}\n`;

function main(args) {
  const texts = collect();
  if (args.includes("--list")) {
    const empty = [...texts].map(([key, { one }]) => [key, one === null ? "" : { one: "", other: "" }]);
    process.stdout.write(write(Object.fromEntries(empty)));
    return;
  }
  const removed = [];
  let failed = false;
  console.log(`${texts.size} English texts`);
  for (const path of files(LOCALES, /\.json$/)) {
    const id = path.match(/(\w+)\.json$/)[1];
    const json = readFileSync(path, "utf8");
    const { wrong, missing, outOfDate, unused, entries } = check(id, json, texts);
    console.log(`\n${id}: ${texts.size - missing.length - outOfDate.length} translated, ${missing.length} missing, ${outOfDate.length} out of date, ${wrong.length} wrong`);
    for (const line of wrong) console.log(`  WRONG ${line}`);
    for (const { now, was } of outOfDate) console.log(`  out of date: "${was}"\n          now: "${now}"`);
    const shown = args.includes("--all") ? missing : missing.slice(0, 10);
    for (const key of shown) console.log(`  missing: "${key}"  (${texts.get(key).places[0]})`);
    if (missing.length > shown.length) console.log(`  and ${missing.length - shown.length} more; --all lists them`);
    const readable = Object.keys(entries).length > 0;
    if (args.includes("--fix") && readable) {
      for (const key of unused) {
        removed.push([id, key, entries[key]]);
        delete entries[key];
      }
      writeFileSync(path, write(entries));
    } else if (readable && json.replaceAll("\r\n", "\n") !== write(entries)) console.log("  not sorted; --fix sorts it");
    if (wrong.length > 0) failed = true;
  }
  if (removed.length > 0) {
    console.log("\nTaken out, no longer used:");
    for (const [id, key, entry] of removed) console.log(`  ${id}: ${JSON.stringify(key)}: ${JSON.stringify(entry)}`);
  }
  if (failed) {
    console.error("\nCorrect the lines marked WRONG in src/locales.");
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
