// The help pages' plain text, read into headings, lists and paragraphs with bold words and links to other pages. A page
// is its title after "# ", then "## " headings, "- " and "1. " lists, and paragraphs with an empty line between them.
// Inside a line: **bold**, [words](page), {key:command} for the key a command has now, and {toggle} for Ctrl or Cmd.
// There is no HTML: anything else is shown as it is written.
import { IS_MAC, toggleKey } from "../platform";
import { shortcutById, shortcutText } from "../shortcuts";
import { t } from "../texts";

export type Inline = { kind: "text" | "bold" | "key"; text: string } | { kind: "link"; text: string; to: string };
export type Block = { kind: "heading" | "paragraph"; inline: Inline[] } | { kind: "list"; ordered: boolean; items: Inline[][] };

export interface Page {
  id: string;
  title: string;
  blocks: Block[];
}

const MARK = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([a-z-]+)\)|\{key:([^}]+)\}|\{toggle\}/g;

function readInline(line: string): Inline[] {
  const out: Inline[] = [];
  let from = 0;
  for (const m of line.matchAll(MARK)) {
    if (m.index > from) out.push({ kind: "text", text: line.slice(from, m.index) });
    from = m.index + m[0].length;
    if (m[1] !== undefined) out.push({ kind: "bold", text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: "link", text: m[2], to: m[3] });
    // A command the user left without a key says so.
    else if (m[4] !== undefined) out.push({ kind: "key", text: shortcutText(m[4]) ?? t("(no key set)") });
    else out.push({ kind: "key", text: toggleKey(IS_MAC) });
  }
  if (from < line.length) out.push({ kind: "text", text: line.slice(from) });
  return out;
}

export function readPage(id: string, source: string): Page {
  const page: Page = { id, title: id, blocks: [] };
  /** Lines of the paragraph being read. */
  let open: string[] = [];
  const close = () => {
    if (open.length > 0) page.blocks.push({ kind: "paragraph", inline: readInline(open.join(" ")) });
    open = [];
  };
  for (const line of source.split(/\r?\n/).map((l) => l.trim())) {
    const item = /^(-|\d+\.) (.+)$/.exec(line);
    if (item) {
      close();
      const ordered = item[1] !== "-";
      const last = page.blocks[page.blocks.length - 1];
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(readInline(item[2]));
      else page.blocks.push({ kind: "list", ordered, items: [readInline(item[2])] });
    } else if (line.startsWith("## ")) {
      close();
      page.blocks.push({ kind: "heading", inline: readInline(line.slice(3)) });
    } else if (line.startsWith("# ")) page.title = line.slice(2);
    else if (line === "") close();
    else open.push(line);
  }
  close();
  return page;
}

const lines = (b: Block): Inline[][] => (b.kind === "list" ? b.items : [b.inline]);

/** The page as the reader sees it, without its title. */
export const plainText = (page: Page): string => page.blocks.flatMap(lines).map((line) => line.map((i) => i.text).join("")).join("\n");

/** The pages it links to. */
export const linksOf = (page: Page): string[] => page.blocks.flatMap(lines).flat().flatMap((i) => (i.kind === "link" ? [i.to] : []));

/** The command ids its keys name that are not in the table of shortcuts. */
export const unknownKeys = (source: string): string[] => [...source.matchAll(/\{key:([^}]+)\}/g)].map((m) => m[1]).filter((id) => !shortcutById(id));

/** The pages that have every word of `query`, those with one in the title first. */
export function findPages(pages: readonly Page[], query: string): Page[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const inTitle = (p: Page) => words.some((w) => p.title.toLowerCase().includes(w));
  const found = pages.filter((p) => {
    const text = `${p.title}\n${plainText(p)}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  return words.length === 0 ? found : [...found.filter(inTitle), ...found.filter((p) => !inTitle(p))];
}
