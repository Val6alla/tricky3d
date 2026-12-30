import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../viewport/api", () => ({ viewport: {}, registerViewport: vi.fn() }));

import { effectiveStatus, FEATURES, helpFor, isMenu } from "../features";
import { shortcutText, useShortcuts } from "../shortcuts";
import { useUi } from "../ui";
import { HelpWindow } from "./HelpWindow";
import { readPages, SOURCES } from "./pages";
import { findPages, linksOf, plainText, readPage, unknownKeys } from "./text";
import { dialogTopic, NO_PAGE, panelTopic, TOPICS, topicOf } from "./topics";

const pages = readPages();
const ids = TOPICS.map((t) => t.id);

/** The app's own source, where every name a page prints in bold must stand. */
const CODE = Object.values(
  import.meta.glob<string>(["../**/*.ts", "../**/*.tsx", "!../**/*.test.*", "../../src-tauri/src/repair/{defaults,shape}.rs"], { query: "?raw", import: "default", eager: true }),
)
  .join("\n")
  .replace(/\\\s+/g, "")
  .replace(/\s+/g, " ");

afterEach(() => {
  useShortcuts.setState({ overrides: {} });
  useUi.setState({ help: null, toasts: [] });
});

describe("the help pages", () => {
  it("are one file per entry of the list", () => {
    expect([...SOURCES.keys()].sort()).toEqual([...ids].sort());
  });

  it("cover every command that is ready, or it is in the list of those that need none", () => {
    const without = FEATURES.filter((f) => effectiveStatus(f) === "ready" && !isMenu(f) && !topicOf(f.id)).map((f) => f.id);
    const allowed = (id: string) => NO_PAGE.some((p) => p === id || (p.startsWith("*") && id.endsWith(p.slice(1))));
    expect(without.filter((id) => !allowed(id))).toEqual([]);
  });

  it("name only commands that exist", () => {
    const patterns = [...TOPICS.flatMap((t) => t.commands), ...NO_PAGE];
    const matches = (p: string) => FEATURES.some((f) => new RegExp(`^${p.replace(/\./g, "\\.").replace(/\*/g, ".*")}$`).test(f.id));
    expect(patterns.filter((p) => !matches(p))).toEqual([]);
  });

  it.each(ids)("%s: has a title, steps, warnings and 60 to 200 words", (id) => {
    const page = pages.find((p) => p.id === id)!;
    const words = plainText(page).split(/\s+/).length;
    expect(page.title).not.toBe(id);
    expect(words).toBeGreaterThanOrEqual(60);
    expect(words).toBeLessThanOrEqual(200);
    expect(page.blocks[0].kind).toMatch(/paragraph|heading/);
    if (id !== "moving-in-the-view") expect(page.blocks.some((b) => b.kind === "list" && b.ordered && b.items.length >= 2)).toBe(true);
    expect(SOURCES.get(id)).not.toMatch(/<\w|https?:/);
  });

  it("link only to pages there are, and name only keys there are", () => {
    for (const p of pages) {
      expect(linksOf(p).filter((to) => !ids.includes(to)), p.id).toEqual([]);
      expect(unknownKeys(SOURCES.get(p.id)!), p.id).toEqual([]);
      expect(plainText(p), p.id).not.toMatch(/\*\*|\]\(|\{key|\{toggle/);
    }
  });

  it("print in bold only names the app shows", () => {
    const missing = pages.flatMap((p) => {
      const bold = p.blocks.flatMap((b) => (b.kind === "list" ? b.items.flat() : b.inline)).filter((i) => i.kind === "bold");
      return bold.filter((b) => !CODE.includes(b.text)).map((b) => `${p.id}: ${b.text}`);
    });
    expect(missing).toEqual([]);
  });

  it("show the key that is set", () => {
    const words = () => plainText(readPages().find((p) => p.id === "first-steps")!);
    expect(words()).toContain(shortcutText("modify.undo")!);
    useShortcuts.setState({ overrides: { "modify.undo": ["f9"], "file.export": [] } });
    expect(words()).toContain("F9 takes back any step.");
    expect(words()).toContain("(no key set)");
  });
});

describe("reading a page", () => {
  it("reads headings, lists, bold words and links, and shows anything else as written", () => {
    const page = readPage("x", "# Title\r\nOne\r\ntwo **three** [four](five).\r\n\r\n## Head\r\n1. a\r\n2. b\r\n- <b>c</b>\r\n");
    expect(page.title).toBe("Title");
    expect(page.blocks.map((b) => b.kind)).toEqual(["paragraph", "heading", "list", "list"]);
    expect(page.blocks[0]).toEqual({
      kind: "paragraph",
      inline: [{ kind: "text", text: "One two " }, { kind: "bold", text: "three" }, { kind: "text", text: " " }, { kind: "link", text: "four", to: "five" }, { kind: "text", text: "." }],
    });
    expect(plainText(page)).toBe("One two three four.\nHead\na\nb\n<b>c</b>");
  });

  it("finds pages by every word, those with one in the title first", () => {
    expect(findPages(pages, "").length).toBe(pages.length);
    expect(findPages(pages, "drain")[0].id).toBe("hollow");
    expect(findPages(pages, "GROOVE clearance")[0].id).toBe("pins-and-grooves");
    expect(findPages(pages, "zebra")).toEqual([]);
  });
});

describe("opening help", () => {
  vi.stubGlobal("window", { setTimeout: () => 0 });

  it("knows each tool's own page", () => {
    expect(panelTopic("tool", "cut", false)).toBe("plane-cut");
    expect(panelTopic("repair", null, true)).toBe("bridge-a-gap");
    expect(dialogTopic({ kind: "settings", tab: "shortcuts" })).toBe("shortcuts");
    expect(dialogTopic({ kind: "about" })).toBeNull();
    const modes = ["modify", "hollow", "repair", "boolean", "library", "label", "measure", "analysis", "collisions"] as const;
    expect(modes.map((m) => panelTopic(m, null, false)).filter((t) => !ids.includes(t))).toEqual([]);
    const kinds = ["platform", "rename-pattern", "group", "plates", "zone", "report", "layers", "platform-stats", "perforation", "base-plate", "select-by-property", "display-colour", "formats", "import-options", "generate-shell", "min-box", "mirror", "shear", "repair-apply", "repair-script-picker"] as const;
    expect(kinds.filter((kind) => !ids.includes(dialogTopic({ kind })!))).toEqual([]);
  });

  it("opens a command's page from the ribbon, and says in a line what one without a page does", () => {
    const run = (id: string) => helpFor(FEATURES.find((f) => f.id === id)!);
    run("modify.cut");
    expect(useUi.getState().help).toBe("plane-cut");
    useUi.setState({ help: null });
    run("home.undo");
    expect(useUi.getState().help).toBeNull();
    expect(useUi.getState().toasts.slice(-1)[0]?.message).toContain("Undo the last change");
  });

  it("shows the list, the page and its links", () => {
    const html = renderToStaticMarkup(<HelpWindow topic="plane-cut" onClose={() => {}} />);
    expect(html).toContain("<h3>Plane cut</h3>");
    expect(html).toContain('aria-current="page">Plane cut</button>');
    expect(html).toContain('class="help-link">Pins and grooves</button>');
    expect(html).not.toContain("help-button");
  });
});
