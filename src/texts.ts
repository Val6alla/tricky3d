// The window's texts in the chosen language. The English text in the code is the key, so a text without a translation
// shows in English by itself. One file per language: src/locales/<id>.json, checked by scripts/locales.mjs.
//
//   t("Merge selected parts")                       a text
//   t("Saved {file}.", { file })                    with values; a translation may put them in any order
//   tn("{n} part selected", "{n} parts selected", n)   a count; the key is the second text
//   t("Back", {}, "to the one before")             one English word with two meanings
//   msg("Merge")                                    in a table built at start: marks the text, t(entry.label) shows it
//
// Whole sentences only: never join a sentence from parts, because the order differs between languages.
import { useSyncExternalStore } from "react";

export type Value = string | number | Message;
export type Values = Readonly<Record<string, Value>>;

/** A text with its values still apart, as Rust sends its messages (src-tauri/src/texts.rs). */
export interface Message {
  text: string;
  /** The text for a count of one, when it differs; the count is the value `n`. */
  one?: string;
  values?: Values;
  /** Stands inside a sentence, without its capital (`mid`). */
  mid?: boolean;
}

/** The languages, each by its own name. One shows in Settings once its file is in src/locales. */
const NAMES = {
  en: "English",
  sr: "Srpski",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
  it: "Italiano",
  pt: "Português (Brasil)",
  pl: "Polski",
  tr: "Türkçe",
  zh: "简体中文",
  ja: "日本語",
} as const;
export type Language = keyof typeof NAMES;

/** What the browser calls them: for the plural rules, lower case and the page's lang, which picks Chinese or Japanese letter shapes. */
const TAGS: Partial<Record<Language, string>> = { sr: "sr-Latn", pt: "pt-BR", zh: "zh-Hans" };
export const languageTag = (id: Language): string => TAGS[id] ?? id;

const files = import.meta.glob<string>("./locales/*.json", { query: "?raw", import: "default" });
export const LANGUAGES: readonly { id: Language; name: string }[] = (Object.keys(NAMES) as Language[])
  .filter((id) => id === "en" || `./locales/${id}.json` in files)
  .map((id) => ({ id, name: NAMES[id] }));

/** One translation: a text, or one per plural form ("one", "few", "many", "other"). */
export type Entry = string | Readonly<Record<string, string>>;
export type Entries = ReadonlyMap<string, Entry>;

interface Current {
  id: Language;
  entries: Entries;
  plural: Intl.PluralRules;
}

const ENGLISH: Current = { id: "en", entries: new Map(), plural: new Intl.PluralRules("en") };
let current: Current = ENGLISH;
const listeners = new Set<() => void>();

const STORAGE_KEY = "tricky3d.language";

/** The entries of a language file that can be used; a broken file or entry is left out, so its texts stay English. */
export function readEntries(json: string): Entries {
  const entries = new Map<string, Entry>();
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return entries;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return entries;
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === "string" && value !== "") entries.set(key, value);
    else if (typeof value === "object" && value !== null && typeof (value as Record<string, unknown>).other === "string") {
      if (Object.values(value).every((form) => typeof form === "string" && form !== "")) entries.set(key, value as Record<string, string>);
    }
  }
  return entries;
}

/** Shows the window in these texts; setLanguage and the tests call it. */
export function showTexts(id: Language, entries: Entries) {
  current = id === "en" && entries.size === 0 ? ENGLISH : { id, entries, plural: new Intl.PluralRules(languageTag(id)) };
  if (typeof document !== "undefined") document.documentElement.lang = languageTag(id);
  for (const listener of listeners) listener();
}

let asked: Language = "en";

/** Changes the language at once and remembers it. A file that cannot be read leaves the texts in English. */
export async function setLanguage(id: Language): Promise<void> {
  asked = id;
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Without storage the choice holds until the app closes.
  }
  await load(id);
}

async function load(id: Language) {
  let entries: Entries = new Map();
  if (id !== "en") {
    try {
      entries = readEntries(await files[`./locales/${id}.json`]());
    } catch (e) {
      console.error(`tricky3D: could not read the language ${id}`, e);
    }
  }
  // Another language may have been picked while the file was read.
  if (asked === id) showTexts(id, entries);
}

/** The language of the last run, before the first drawing. English needs no file and returns null: nothing to wait for. */
export function startLanguage(): Promise<void> | null {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // The first start, or no storage: English.
  }
  const known = LANGUAGES.find((l) => l.id === stored);
  if (!known || known.id === "en") return null;
  asked = known.id;
  return load(known.id);
}

export const language = (): Language => current.id;

/** What `make` returns with its texts in English, whatever the window shows. */
export function inEnglish<T>(make: () => T): T {
  const shown = current;
  current = ENGLISH;
  try {
    return make();
  } finally {
    current = shown;
  }
}

export function onLanguageChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The language, drawing the component again when it changes. App uses it, so everything below follows. */
export const useLanguage = (): Entries => useSyncExternalStore(onLanguageChange, () => current.entries, () => current.entries);

/** Marks a text in a table for scripts/locales.mjs; it stays English there, and t() translates it where it is shown. */
export const msg = (text: string, _context?: string): string => text;

/** How a language file writes a text whose meaning needs a word of explanation: "Back [[to the one before]]". */
const keyOf = (text: string, context?: string) => (context ? `${text} [[${context}]]` : text);

const show = (value: Value): string => (typeof value === "object" ? tm(value) : String(value));

export function fill(template: string, values: Values): string {
  return template.replace(/\{(\w+)\}/g, (place, name: string) => (name in values ? show(values[name]) : place));
}

/** The count a value stands for: 1204, or "1,204" as it is written. */
const countOf = (value: Value | undefined): number => (typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(/,/g, "")) : NaN);

function formFor(entry: Entry, n: number): string {
  if (typeof entry === "string") return entry;
  return (Number.isNaN(n) ? undefined : entry[current.plural.select(n)]) ?? entry.other;
}

/** The template in the current language, or the English one. */
export function template(text: string, values: Values = {}, context?: string): string {
  const entry = current.entries.get(keyOf(text, context)) ?? (context ? current.entries.get(text) : undefined);
  return entry === undefined ? text : formFor(entry, countOf(values.n));
}

export function t(text: string, values: Values = {}, context?: string): string {
  return fill(template(text, values, context), values);
}

/** A text with a count, `{n}` in it unless `values` writes it another way ("1,204"). */
export function tn(one: string, other: string, n: number, values: Values = {}): string {
  const entry = current.entries.get(other);
  return fill(entry === undefined ? (n === 1 ? one : other) : formFor(entry, n), { n, ...values });
}

/** A message from Rust. A plain text, from a place without a template yet, shows as it is unless it is a key itself. */
export function tm(message: Message | string): string {
  if (typeof message === "string") return t(message);
  const values = message.values ?? {};
  const text = message.one === undefined ? t(message.text, values) : tn(message.one, message.text, countOf(values.n), values);
  return message.mid ? mid(text) : text;
}

/** A name that stands inside a sentence, without its capital: "merge parts". German keeps the capitals of its nouns. */
export function mid(text: string): string {
  if (current.id === "en") return text.toLowerCase();
  if (current.id === "de") return text;
  // "QR", and the Z of an axis, keep their capitals.
  return text.replace(/\p{L}+/gu, (word, at: number) => (word === word.toUpperCase() && (word.length > 1 || at > 0) ? word : word.toLocaleLowerCase(languageTag(current.id))));
}

/** "a, b and c". */
export function listOf(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? "";
  return t("{list} and {last}", { list: items.slice(0, -1).join(t(", ", {}, "between names in a list")), last: items[items.length - 1] });
}

/** The first `most` names, and how many more there are: "a, b and 4 more". */
export function namesOf(names: readonly string[], most: number): string {
  const list = names.slice(0, most).join(", ");
  return names.length > most ? t("{names} and {n} more", { names: list, n: names.length - most }) : list;
}
