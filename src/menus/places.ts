// Every place a command sits, walked from the menus and the ribbon the app really shows. Find a command lists these,
// and the layout test compares them with the expected layout.
import { FEATURES, TABS, contextualTabs, effectiveStatus, type Feature, type TabId } from "../features";
import { CONTEXT_MENUS, rowsUnder } from "./contextMenus";
import { tabMenuEntries, type MenuEntry } from "./entries";

export interface Place {
  /** Where it is, outermost first: tab and group, or menu and submenus. */
  path: string[];
  feature: Feature;
}

/** The menus of the tab row, and their names there. */
export const TAB_MENUS: { tab: TabId; label: string }[] = [
  { tab: "file", label: "File" },
  { tab: "view", label: "View" },
  { tab: "settings", label: "Settings" },
  { tab: "help", label: "Help" },
];

/** Menus whose rows are made while the app runs (Recent) have no fixed commands to list. */
const LIVE_MENUS = new Set(["file.recent"]);

function walk(entries: readonly MenuEntry[], path: string[], out: Place[]) {
  for (const f of entries) {
    if (f === "-") continue;
    out.push({ path, feature: f });
    if (!LIVE_MENUS.has(f.id)) walk(rowsUnder(f), [...path, f.label], out);
  }
}

/** The ribbon tabs, left to right, then the tab row's menus. */
export function ribbonPlaces(): Place[] {
  const out: Place[] = [];
  for (const tab of [...TABS, ...contextualTabs()]) {
    for (const f of FEATURES) {
      if (f.tab !== tab.id || f.parent) continue;
      const path = [tab.label, f.group];
      out.push({ path, feature: f });
      walk(rowsUnder(f), f.caption ? path : [...path, f.label], out);
    }
  }
  for (const { tab, label } of TAB_MENUS) walk(tabMenuEntries(tab), [label], out);
  return out;
}

export function contextPlaces(): Place[] {
  const out: Place[] = [];
  for (const { label, entries } of Object.values(CONTEXT_MENUS)) walk(entries(), [`Right-click: ${label}`], out);
  return out;
}

const opensMenu = (f: Feature) => rowsUnder(f).length > 0;

/**
 * Every command once, at the first place it sits (the ribbon before the menus), with the other places it is in. Those
 * with the first word in their name come first, then those it is another word for, then those with it in their place.
 */
export function findCommands(query: string, hideSoon: boolean): { feature: Feature; path: string[]; more: number }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const found = new Map<unknown, { feature: Feature; path: string[]; more: number }>();
  for (const { path, feature } of [...ribbonPlaces(), ...contextPlaces()]) {
    if (opensMenu(feature) && effectiveStatus(feature) === "ready") continue;
    if (hideSoon && effectiveStatus(feature) === "soon") continue;
    const text = `${feature.label} ${feature.otherWords ?? ""} ${path.join(" ")}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    // The same function is the same command under any name; Soon entries go by their name.
    const key = feature.run ?? feature.label.toLowerCase();
    const known = found.get(key);
    if (known) known.more++;
    else found.set(key, { feature, path, more: 0 });
  }
  const rank = ({ label, otherWords }: Feature) => {
    const at = label.toLowerCase().indexOf(words[0]);
    return at === 0 ? 0 : at > 0 ? 1 : otherWords?.includes(words[0]) ? 2 : 3;
  };
  return [...found.values()].sort((a, b) => rank(a.feature) - rank(b.feature));
}
