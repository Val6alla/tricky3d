// Keeping a big kit in order: groups in the parts tree (Part.group, a group is there while a part is in it), names by
// pattern and part colours. Each command is one undo step.
import { hasColours } from "../texture/paint";
import { useStore, type Part, type PartPatch } from "../store";
import { toast } from "../ui";
import { patternNames, type NamePattern } from "./names";
import { msg, t } from "../texts";

const s = () => useStore.getState();

/** The selected parts in the parts list's order. */
export function selectedParts(): Part[] {
  const chosen = new Set(s().selection);
  return s().parts.filter((p) => chosen.has(p.id));
}

export const groupNames = (parts: readonly Part[]): string[] => [...new Set(parts.flatMap((p) => p.group ?? []))];

/** The heading a part is listed under in the tree: its group, or "\0" for the no-build zones. */
export const ZONES = "\0";
export const headingOf = (p: Part): string | undefined => (p.zone ? ZONES : p.group || undefined);

/** The parts as the tree lists them: a group's parts together, where its first part is, and the no-build zones last. */
export function treeOrder(all: readonly Part[]): Part[] {
  const parts = all.some((p) => p.zone) ? [...all.filter((p) => !p.zone), ...all.filter((p) => p.zone)] : all;
  if (!parts.some((p) => p.group)) return parts as Part[];
  const byGroup = new Map<string, Part[]>();
  for (const p of parts) {
    if (!headingOf(p)) continue;
    const mine = byGroup.get(headingOf(p)!);
    if (mine) mine.push(p);
    else byGroup.set(headingOf(p)!, [p]);
  }
  return parts.flatMap((p) => {
    if (!headingOf(p)) return [p];
    const mine = byGroup.get(headingOf(p)!) ?? [];
    byGroup.delete(headingOf(p)!);
    return mine;
  });
}

/** "Group 1", or the next number no group has. */
export function freshGroupName(parts: readonly Part[]): string {
  const taken = new Set(groupNames(parts));
  for (let n = 1; ; n++) if (!taken.has(`Group ${n}`)) return `Group ${n}`;
}

/** Puts the selected parts into the group `name`, out of the ones they were in. */
export function groupSelected(name: string): void {
  s().patchParts(s().selection, { group: name.trim() }, msg("Group parts"));
}

export function ungroupSelected(): void {
  s().patchParts(s().selection, { group: "" }, msg("Take out of group"));
}

/** Gives a group another name; the name of another group puts the two together. */
export function renameGroup(from: string, to: string): void {
  const ids = s().parts.filter((p) => p.group === from && !p.zone).map((p) => p.id);
  s().patchParts(ids, { group: to.trim() }, msg("Rename group"));
}

export function renameByPattern(pattern: NamePattern): void {
  const parts = treeOrder(selectedParts());
  const names = patternNames(parts, pattern);
  s().patchEach(new Map(parts.map((p, i) => [p.id, { name: names[i] }])), msg("Rename by pattern"));
}

// ---------------------------------------------------------------------------------------------
// Colours

/** hue 0 to 1, as "#rrggbb": strong enough to tell parts apart, light enough to show their shape. */
export function hueColour(hue: number): string {
  const [sat, light] = [0.45, 0.66];
  const part = (n: number) => {
    const k = (n + hue * 12) % 12;
    const v = light - sat * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, "0");
  };
  return `#${part(0)}${part(8)}${part(4)}`;
}

/** The patch that makes `color` seen: colours from a file, which cover it, are switched off. */
const coloured = (p: Part, color: string): PartPatch => ({ color, ...(hasColours(p) ? { showColours: false } : {}) });

export function setDisplayColour(color: string): void {
  s().patchEach(new Map(selectedParts().map((p) => [p.id, coloured(p, color)])), msg("Change display colour"));
}

/** A colour of its own for each selected part, or every part when none is selected. Neighbours in the list differ most. */
export function randomColours(random: () => number = Math.random): void {
  const { parts, selection } = s();
  const targets = selection.length > 0 ? selectedParts() : parts;
  if (targets.length === 0) return toast(t("There are no parts to colour."));
  const start = random();
  // Steps of the golden ratio spread any number of hues evenly round the circle.
  s().patchEach(new Map(targets.map((p, i) => [p.id, coloured(p, hueColour((start + i * 0.618034) % 1))])), msg("Randomize display colours"));
}
