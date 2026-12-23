import { FEATURES, childrenOf, isHidden, type Feature, type TabId } from "../features";

/** A menu row: a feature, or "-" for a separator. */
export type MenuEntry = Feature | "-";

/** Puts a separator wherever the group changes, so a menu reads in sections. */
export function sectioned(features: Feature[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  features.forEach((f, i) => {
    if (i > 0 && f.group !== features[i - 1].group) out.push("-");
    out.push(f);
  });
  return out;
}

/** Drops hidden entries, then any separator left at either end or next to another one. */
export function tidy(entries: MenuEntry[], hideSoon: boolean): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const e of entries) {
    if (e === "-") {
      if (out.length > 0 && out[out.length - 1] !== "-") out.push(e);
    } else if (!isHidden(e, hideSoon)) {
      out.push(e);
    }
  }
  if (out[out.length - 1] === "-") out.pop();
  return out;
}

export function submenuEntries(id: string): MenuEntry[] {
  return sectioned(childrenOf(id));
}

/** A menu of the tab row (File, View, Settings, Help): its top-level entries, one section per group. */
export function tabMenuEntries(tab: TabId): MenuEntry[] {
  return sectioned(FEATURES.filter((f) => f.tab === tab && !f.parent));
}
