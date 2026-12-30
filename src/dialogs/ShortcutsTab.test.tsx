import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("../viewport/api", () => ({ viewport: {}, registerViewport: vi.fn() }));

import { SHORTCUTS } from "../shortcuts";
import { SettingsDialog } from "./SettingsDialog";
import { findShortcuts, nameOf } from "./ShortcutsTab";

const text = (s: string) => s.replace(/&/g, "&amp;");

it("lists every command with a key, and marks the keys that cannot change", () => {
  const html = renderToStaticMarkup(<SettingsDialog tab="shortcuts" onClose={() => {}} />);
  for (const s of SHORTCUTS) expect(html, s.id).toContain(text(nameOf(s)));
  expect(html.match(/<li /g)).toHaveLength(SHORTCUTS.length);
  expect(html).toMatch(/<kbd class="sc-fixed"[^>]*>Esc<\/kbd>/);
  expect(html).not.toContain("Reset all</button>");
});

it("opens on General otherwise", () => {
  const html = renderToStaticMarkup(<SettingsDialog onClose={() => {}} />);
  expect(html).toContain("Hide unavailable features");
  expect(html).toMatch(/aria-selected="true"[^>]*>General</);
});

it("finds by name and by key", () => {
  const ids = (q: string) => findShortcuts(q, {}).map((s) => s.id);
  expect(ids("undo")).toEqual(["modify.undo"]);
  expect(ids("ctrl+k")).toEqual(["analyze.collisions"]);
  expect(ids("turn 90 shift")).toEqual(["rotate.-x", "rotate.-y", "rotate.-z"]);
  expect(ids("")).toHaveLength(SHORTCUTS.length);
  expect(ids("nothing like it")).toEqual([]);
});
