// The texts themselves, bundled with the app and loaded with the Help window.
import { readPage, type Page } from "./text";
import { TOPICS } from "./topics";

const FILES = import.meta.glob<string>("./en/*.md", { query: "?raw", import: "default", eager: true });

/** Each page's file as written, by its id. */
export const SOURCES: ReadonlyMap<string, string> = new Map(Object.entries(FILES).map(([path, text]) => [path.replace(/^.*\/|\.md$/g, ""), text]));

/** Every page in the list's order. Read anew each time, because the keys in the text can change. */
export const readPages = (): Page[] => TOPICS.map((t) => readPage(t.id, SOURCES.get(t.id) ?? ""));
