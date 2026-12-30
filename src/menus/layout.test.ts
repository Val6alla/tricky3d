import { describe, expect, it, vi } from "vitest";

vi.mock("../viewport/api", () => ({ viewport: {}, registerViewport: vi.fn() }));

import { FEATURES, TABS, effectiveStatus, shortcutOf } from "../features";
import { groupsFor } from "../ribbon/layout";
// The layout the app must have: tab and group or menu and submenu, in order, each with [id, name, shortcut].
import expected from "./layout.expected.json";
import { contextPlaces, findCommands, ribbonPlaces } from "./places";
// Every entry that was ready before the menus were laid out anew.
import readyBefore from "./readyBefore.json";

const places = [...ribbonPlaces(), ...contextPlaces()];

/** Entries that went, and the command that took their place. */
const MOVED: Record<string, string[]> = {
  "home.export": ["file.export", "modify.export"],
  "home.import": ["home.add-part", "file.import"],
  "home.add-test-cube": ["file.add-test-cube"],
  "home.hollow-tool": ["modify.hollow-tool"],
  "arrange.packing": ["arrange.pack-box", "arrange.pack-2d", "arrange.pack-3d", "arrange.pack-monte-carlo"],
  "context.export": ["file.export"],
  "context.toggle-visible": ["context.hide-selected", "view.show-selected"],
  "context.show-all": ["view.show-all"],
};

describe("the layout", () => {
  it("has every menu, group and entry where the layout file has it, with its name and shortcut", () => {
    const shown: { at: string; entries: string[][] }[] = [];
    for (const { path, feature } of places) {
      const at = path.join(" > ");
      if (shown[shown.length - 1]?.at !== at) shown.push({ at, entries: [] });
      shown[shown.length - 1].entries.push([feature.id, feature.label, ...(shortcutOf(feature) ? [shortcutOf(feature)!] : [])]);
    }
    expect(shown).toEqual(expected);
  });

  it("draws the ribbon's groups in that order", () => {
    for (const tab of TABS) {
      const drawn = groupsFor(tab.id, false).map((g) => g.name);
      const listed = expected.map((r) => r.at.split(" > ")).filter(([t]) => t === tab.label);
      expect(drawn).toEqual([...new Set(listed.map(([, group]) => group))]);
    }
  });

  it("lost no command that worked before, and keeps each within reach", () => {
    const reach = new Map([...places.map((p) => p.feature), ...FEATURES.filter((f) => f.tab === "quick")].map((f) => [f.id, f]));
    const lost = readyBefore.flatMap(({ id }) => MOVED[id] ?? [id]).filter((id) => {
      const f = reach.get(id);
      return !f || effectiveStatus(f) !== "ready";
    });
    expect(lost).toEqual([]);
  });

  it("offers every working part command of the ribbon in the right-click menu too", () => {
    const rightClick = new Set(contextPlaces().map((p) => p.feature.run));
    const missing = ribbonPlaces()
      .filter(({ path, feature }) => TABS.some((t) => t.label === path[0]) && feature.run && effectiveStatus(feature) === "ready" && !rightClick.has(feature.run))
      .map(({ feature }) => feature.id)
      // Saving, undo, where the camera looks and the platform's size are not about a part.
      .filter((id) => !/\.(save|undo|redo|zoom-\w+|platform-size)$/.test(id));
    expect(missing).toEqual([]);
  });
});

describe("Find a command", () => {
  it("lists what matches the letters typed, each command once, with where it is", () => {
    const found = findCommands("mir", false);
    expect(found[0].feature.label).toBe("Mirror");
    expect(found[0].path).toEqual(["Modify", "Mirror and scale"]);
    expect(found.filter((f) => f.feature.run === found[0].feature.run)).toHaveLength(1);
    expect(found[0].more).toBeGreaterThan(0);
  });

  it("finds by several words and by place, and leaves Soon entries out when they are hidden", () => {
    expect(findCommands("shells split", false).map((f) => f.feature.label)).toContain("Split shells into parts");
    expect(findCommands("lattice", false).length).toBeGreaterThan(0);
    expect(findCommands("lattice", true)).toEqual([]);
    expect(findCommands("  ", false)).toEqual([]);
  });

  it("finds a command by the other words people use for it, after those with the word in their name", () => {
    const labels = (query: string) => findCommands(query, true).map((f) => f.feature.label);
    const others: Record<string, string[]> = {
      "Highlight triangles": ["polygons", "wireframe", "mesh", "edges"],
      "Show texture and colour": ["textures", "colors", "material", "picture"],
      "Free cut": ["polygon cut", "lasso"],
      "Split shells into parts": ["separate", "loose parts"],
      "Close all holes": ["fill"],
      "Merge selected parts": ["join", "combine"],
    };
    for (const [label, words] of Object.entries(others)) for (const w of words) expect([w, labels(w)]).toEqual([w, expect.arrayContaining([label])]);
    const mesh = labels("mesh");
    const named = mesh.filter((l) => l.toLowerCase().includes("mesh"));
    expect(named.length).toBeGreaterThan(0);
    expect(mesh.slice(0, named.length + 1)).toEqual([...named, "Highlight triangles"]);
  });

  it("finds every working command by its name", () => {
    for (const { feature } of ribbonPlaces()) {
      if (!feature.run || effectiveStatus(feature) !== "ready") continue;
      expect([feature.id, findCommands(feature.label, false).some((f) => f.feature.run === feature.run)]).toEqual([feature.id, true]);
    }
  });
});
