// Every key the app has, in one table: the command, its default keys and where they work. The window's key handler
// (src/keyboard.ts), the menus, the tooltips, Find a command, Settings › Shortcuts and the help pages all read it here,
// and only what the user changed is stored.
//
// A key is written as "mod+shift+z": mod is Cmd on a Mac and Ctrl elsewhere, ctrl is the Control key itself (the
// same as mod where there is no Cmd), then shift, then the key as the browser names it, in lower case.
import { create } from "zustand";
import { IS_MAC } from "./platform";
import { loadSetting, saveSetting } from "./store";
import { msg, t } from "./texts";

/** Where a key works: in the 3D view, while a part is repaired, or in both. */
export type Where = "view" | "repair" | "both";
export type ShortcutGroup = "files" | "parts" | "view" | "move" | "repair";

export const GROUP_LABELS: Record<ShortcutGroup, string> = {
  files: msg("Files and editing"),
  parts: msg("Parts"),
  view: msg("View"),
  move: msg("Moving and turning a part"),
  repair: msg("Repair"),
};

export interface Shortcut {
  /** The command: a feature id (src/features.ts), or one of the commands src/keyboard.ts runs itself. */
  id: string;
  group: ShortcutGroup;
  where: Where;
  keys: readonly string[];
  /** The default keys on a Mac, where they differ. */
  mac?: readonly string[];
  /** Keys it always has, whatever is set: Esc cancels everywhere. */
  always?: readonly string[];
  /** Its name in the list, for keys that run no menu command and for commands whose label needs its menu to be clear. */
  name?: string;
}

const entry = (group: ShortcutGroup, where: Where, id: string, keys: readonly string[], more: Partial<Shortcut> = {}): Shortcut => ({ id, group, where, keys, ...more });

export const SHORTCUTS: readonly Shortcut[] = [
  entry("files", "both", "file.new", ["mod+n"]),
  entry("files", "both", "file.open", ["mod+o"]),
  entry("files", "both", "file.save", ["mod+s"]),
  entry("files", "both", "file.export", ["mod+shift+e"]),
  entry("files", "both", "modify.undo", ["mod+z"]),
  entry("files", "both", "modify.redo", ["mod+y", "mod+shift+z"], { mac: ["mod+shift+z", "mod+y"] }),
  entry("files", "view", "context.copy", ["mod+c"]),
  entry("files", "view", "context.paste", ["mod+v"]),
  entry("files", "both", "view.find-command", ["s"]),
  entry("files", "view", "escape", [], { always: ["escape"], name: msg("Cancel, or go back one step") }),

  entry("parts", "view", "home.select-all", ["mod+a"]),
  entry("parts", "view", "home.invert-selection", ["mod+i"]),
  entry("parts", "view", "context.delete", ["delete"], { mac: ["delete", "backspace"] }),
  entry("parts", "view", "home.rename", ["f2"]),
  entry("parts", "view", "home.duplicate-count", ["mod+d"], { name: msg("Duplicate: same position") }),
  entry("parts", "view", "home.duplicate-fill", ["mod+f"], { name: msg("Duplicate: fill by build volume") }),
  entry("parts", "view", "home.duplicate-grid", ["mod+x"], { name: msg("Duplicate: fill by total count") }),
  entry("parts", "both", "view.hide-selected", ["ctrl+h"]),
  entry("parts", "both", "view.show-selected", ["mod+shift+h"]),
  entry("parts", "view", "home.display-colour", ["shift+c"]),
  entry("parts", "view", "home.random-colours", ["shift+r"]),
  entry("parts", "view", "analyze.platform-statistics", ["f5"], { name: msg("Platform statistics") }),
  entry("parts", "view", "analyze.collisions", ["mod+k"]),
  entry("parts", "both", "modify.manipulate-mesh", ["mod+t"]),

  entry("view", "both", "zoom-in", ["q"], { name: msg("Zoom in") }),
  entry("view", "both", "zoom-out", ["a"], { name: msg("Zoom out") }),
  entry("view", "view", "home.zoom-selected", ["f"], { name: msg("Zoom to the selected parts") }),
  entry("view", "both", "home.zoom-area", ["f1"], { name: msg("Zoom to an area") }),
  entry("view", "both", "finish-outline", [], { always: ["enter"], name: msg("Close the polygon being drawn in the view") }),
  entry("view", "both", "view.iso", ["h"], { name: msg("Isometric view") }),
  entry("view", "both", "next-view", [" "], { name: msg("Next view: front, right, back, left, top, bottom, isometric") }),
  entry("view", "both", "previous-view", ["shift+ "], { name: msg("Previous view") }),
  entry("view", "both", "view.screenshot", ["mod+shift+p"]),
  entry("view", "both", "view.show-platform", ["mod+p"]),
  entry("view", "view", "view.show-no-build", ["shift+n"]),
  entry("view", "both", "view.always-show-gizmo", ["mod+shift+g"]),
  entry("view", "both", "view.highlight-triangles", ["mod+g"]),
  entry("view", "both", "view.show-textures", ["ctrl+m"]),
  entry("view", "both", "view.highlight-backfaces", ["mod+b"]),
  entry("view", "both", "view.highlight-edges", ["mod+e"]),
  entry("view", "both", "view.show-names", ["mod+l"]),

  entry("move", "view", "gizmo.combined", ["w", "e"], { name: msg("Move and rotate gizmo") }),
  entry("move", "view", "gizmo.scale", ["r"], { name: msg("Scale gizmo") }),
  entry("move", "view", "home.move", ["mod+shift+m"]),
  entry("move", "view", "home.rotate", ["mod+shift+r"]),
  entry("move", "view", "home.scale", ["mod+shift+s"]),
  entry("move", "view", "home.orient", ["mod+shift+o"]),
  entry("move", "view", "arrange.place-on-platform", ["mod+arrowdown"]),
  entry("move", "view", "arrange.min-box", ["ctrl+q"]),
  entry("move", "view", "move.-x", ["arrowleft", "shift+arrowleft"], { name: msg("Move 1 mm left (X)") }),
  entry("move", "view", "move.x", ["arrowright", "shift+arrowright"], { name: msg("Move 1 mm right (X)") }),
  entry("move", "view", "move.y", ["arrowup", "shift+arrowup"], { name: msg("Move 1 mm back (Y)") }),
  entry("move", "view", "move.-y", ["arrowdown", "shift+arrowdown"], { name: msg("Move 1 mm to the front (Y)") }),
  entry("move", "view", "move.z", ["pageup", "shift+pageup"], { name: msg("Move 1 mm up (Z)") }),
  entry("move", "view", "move.-z", ["pagedown", "shift+pagedown"], { name: msg("Move 1 mm down (Z)") }),
  entry("move", "view", "rotate.x", ["x"], { name: msg("Turn 90° about X") }),
  entry("move", "view", "rotate.y", ["y"], { name: msg("Turn 90° about Y") }),
  entry("move", "view", "rotate.z", ["z"], { name: msg("Turn 90° about Z") }),
  entry("move", "view", "rotate.-x", ["shift+x"], { name: msg("Turn 90° about X, the other way") }),
  entry("move", "view", "rotate.-y", ["shift+y"], { name: msg("Turn 90° about Y, the other way") }),
  entry("move", "view", "rotate.-z", ["shift+z"], { name: msg("Turn 90° about Z, the other way") }),

  entry("repair", "repair", "repair.select-triangle", ["f5"], { name: msg("Select single triangles") }),
  entry("repair", "repair", "repair.select-surface", ["f6"], { name: msg("Select a surface") }),
  entry("repair", "repair", "repair.select-shell", ["f7"], { name: msg("Select a shell") }),
  entry("repair", "repair", "repair.select-all", ["mod+a"], { name: msg("Select all triangles") }),
  entry("repair", "repair", "repair.select-toggle", ["mod+i"], { name: msg("Invert the triangle selection") }),
  entry("repair", "repair", "repair.select-none", ["f8"], { always: ["escape"], name: msg("Select no triangle") }),
  entry("repair", "repair", "repair-ctx.expand", ["=", "+"]),
  entry("repair", "repair", "repair-ctx.shrink", ["-"]),
  entry("repair", "repair", "repair.remove-triangles", ["delete"], { mac: ["delete", "backspace"], name: msg("Remove the selected triangles") }),
  entry("repair", "repair", "repair-ctx.hide-triangles", ["i"]),
  entry("repair", "repair", "repair-ctx.show-triangles", ["v"]),
  entry("repair", "repair", "repair.zoom-selected", ["f"], { name: msg("Zoom to the selected triangles") }),
];

const byId = new Map(SHORTCUTS.map((s) => [s.id, s]));
export const shortcutById = (id: string): Shortcut | undefined => byId.get(id);

/** Commands with only keys that cannot change. */
export const isFixed = (s: Shortcut): boolean => s.keys.length === 0 && s.always !== undefined;

/** The keys the user set, by command. An empty list is a command without a key. */
export type Overrides = Readonly<Record<string, readonly string[]>>;

const meet = (a: Where, b: Where) => a === b || a === "both" || b === "both";
const sameKeys = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

/** Without a Cmd key, Control is the modifier. */
const native = (key: string, isMac: boolean) => (isMac ? key : key.replace(/^ctrl\+/, "mod+"));

export const defaultKeys = (s: Shortcut, isMac: boolean = IS_MAC): string[] => ((isMac && s.mac) || s.keys).map((k) => native(k, isMac));

/** Worked out once for each set of changes: every menu row and key press asks. */
const worked = new WeakMap<Overrides, Map<boolean, Map<string, readonly string[]>>>();

/** The keys each command has now: what the user set, and the defaults that were not given to another command. */
export function allKeys(overrides: Overrides, isMac: boolean = IS_MAC): Map<string, readonly string[]> {
  const known = worked.get(overrides) ?? new Map<boolean, Map<string, readonly string[]>>();
  worked.set(overrides, known);
  const before = known.get(isMac);
  if (before) return before;
  const set = SHORTCUTS.filter((s) => overrides[s.id]);
  const keys = new Map(
    SHORTCUTS.map((s): [string, readonly string[]] => [
      s.id,
      overrides[s.id] ?? defaultKeys(s, isMac).filter((k) => !set.some((o) => meet(o.where, s.where) && overrides[o.id].includes(k))),
    ]),
  );
  known.set(isMac, keys);
  return keys;
}

export interface ShortcutsState {
  overrides: Overrides;
}

const STORAGE_KEY = "tricky3d.shortcuts";

/** What was stored, without anything this version cannot use: unknown commands, keys that are broken or not allowed. */
export function readOverrides(raw: string | null, isMac: boolean = IS_MAC): Overrides {
  let stored: unknown;
  try {
    stored = JSON.parse(raw ?? "null");
  } catch {
    return {};
  }
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const out: Record<string, readonly string[]> = {};
  for (const s of SHORTCUTS) {
    const keys = (stored as Record<string, unknown>)[s.id];
    if (isFixed(s) || !Array.isArray(keys) || !keys.every((k) => typeof k === "string" && isKey(k, isMac) && refusal(k, isMac) === null)) continue;
    const taken = SHORTCUTS.some((o) => out[o.id] && meet(o.where, s.where) && out[o.id].some((k) => keys.includes(k)));
    if (!taken && !sameKeys(keys, defaultKeys(s, isMac))) out[s.id] = [...new Set<string>(keys)];
  }
  return out;
}

// ---------- Key presses ----------

export type KeyPress = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">;

/**
 * The pressed key in lower case. On a non-Latin layout (Cyrillic, Greek...) a letter key reports
 * its own script, so Ctrl+Z arrives as "я"; the physical key from `code` is used instead.
 */
export function keyOf(e: Pick<KeyboardEvent, "key" | "code">): string {
  const key = e.key.toLowerCase();
  const physical = /^Key([A-Z])$/.exec(e.code);
  if (physical && /^\p{L}$/u.test(key) && !/^[a-z]$/.test(key)) return physical[1].toLowerCase();
  return key;
}

/** Characters such as + and -: some layouts type them with Shift, so Shift does not count for them. */
const isSign = (key: string) => key.length === 1 && !/[\p{L}\p{N} ]/u.test(key);

const withShift = (e: KeyPress) => {
  const key = keyOf(e);
  return e.shiftKey && !isSign(key) ? `shift+${key}` : key;
};

/** The names a key press goes by in the table, the closest first. With Alt it has none: Ctrl+Alt is AltGr on Windows. */
export function pressed(e: KeyPress, isMac: boolean = IS_MAC): string[] {
  if (e.altKey) return [];
  const key = withShift(e);
  if (!e.ctrlKey && !e.metaKey) return [key];
  // Either modifier is accepted everywhere, but on a Mac a key set with Control itself comes first.
  return isMac && !e.metaKey ? [`ctrl+${key}`, `mod+${key}`] : [`mod+${key}`];
}

/** The command a key press runs, or null. */
export function commandFor(e: KeyPress, isMac: boolean, repairing: boolean, overrides: Overrides = useShortcuts.getState().overrides): string | null {
  const keys = allKeys(overrides, isMac);
  const here = SHORTCUTS.filter((s) => meet(s.where, repairing ? "repair" : "view"));
  for (const key of pressed(e, isMac)) {
    const found = here.find((s) => s.always?.includes(key) || keys.get(s.id)!.includes(key));
    if (found) return found.id;
  }
  return null;
}

/** Whether a key press is one of a command's keys, for lists that handle it themselves (F2 in the parts tree). */
export function isKeyFor(id: string, e: KeyPress): boolean {
  const keys = allKeys(useShortcuts.getState().overrides).get(id) ?? [];
  return pressed(e).some((k) => keys.includes(k));
}

// ---------- Names ----------

const KEY_NAMES: Record<string, string> = {
  " ": "Space",
  escape: "Esc",
  enter: "Enter",
  delete: "Del",
  backspace: "Backspace",
  insert: "Insert",
  home: "Home",
  end: "End",
  arrowleft: "Left",
  arrowright: "Right",
  arrowup: "Up",
  arrowdown: "Down",
  pageup: "Page Up",
  pagedown: "Page Down",
};

/** A key as it is shown: Ctrl+Shift+Z, or Cmd+Shift+Z on a Mac. */
export function keyText(key: string, isMac: boolean = IS_MAC): string {
  const [, modifier, shift, last] = split(key);
  const name = KEY_NAMES[last] ?? (last.length === 1 || /^f\d+$/.test(last) ? last.toUpperCase() : last);
  return `${modifier === "mod+" ? (isMac ? "Cmd+" : "Ctrl+") : modifier ? "Ctrl+" : ""}${shift ? "Shift+" : ""}${name}`;
}

function split(key: string): [string, string, string, string] {
  const [, modifier = "", shift = "", last] = /^(mod\+|ctrl\+)?(shift\+)?([\s\S]+)$/.exec(key) ?? ["", "", "", key];
  return [key, modifier, shift, last];
}

/** The first key of a command, as menus and tooltips show it; undefined when it has none. */
export function shortcutText(id: string | undefined, overrides: Overrides = useShortcuts.getState().overrides, isMac: boolean = IS_MAC): string | undefined {
  const s = id === undefined ? undefined : byId.get(id);
  if (!s) return undefined;
  const key = [...allKeys(overrides, isMac).get(s.id)!, ...(s.always ?? [])][0];
  return key === undefined ? undefined : keyText(key, isMac);
}

// ---------- Changing a key ----------

const isKey = (key: string, isMac: boolean) => {
  const [, modifier, shift, last] = split(key);
  if (last !== last.toLowerCase() || (modifier === "ctrl+" && !isMac)) return false;
  if (shift && isSign(last)) return false;
  return [...last].length === 1 || /^f([1-9]|1\d|2[0-4])$/.test(last) || last in KEY_NAMES;
};

/** Why a key cannot be set, or null. */
export function refusal(key: string, isMac: boolean = IS_MAC): string | null {
  const [, modifier, shift, last] = split(key);
  const name = keyText(key, isMac);
  if (last === "escape") return t("Esc always cancels, so it cannot be given to a command.");
  if (last === "tab" && modifier) return isMac ? t("{name} belongs to macOS.", { name }) : t("{name} belongs to the system.", { name });
  if (last === "tab") return t("Tab moves from field to field.");
  if (last === "enter") return t("Enter presses the button in focus.");
  if (isMac && modifier === "mod+") {
    const kept = shift ? ["q", "3", "4", "5", " ", "`", "w"] : ["q", "h", "m", "w", " ", "`"];
    if (kept.includes(last)) return t("{name} belongs to macOS.", { name });
  }
  if (isMac && modifier === "ctrl+" && (last === " " || last.startsWith("arrow"))) return t("{name} belongs to macOS.", { name });
  return null;
}

/**
 * The key a press sets: its name, or why it is refused. Null while only Ctrl, Shift or Alt is held, since a key may
 * follow.
 */
export function readKey(e: KeyPress, isMac: boolean = IS_MAC): { key: string } | { refused: string } | null {
  if (["Control", "Shift", "Alt", "AltGraph", "Meta", "OS"].includes(e.key)) return null;
  if (e.altKey) {
    if (e.ctrlKey) return { refused: t("Ctrl+Alt is AltGr on many keyboards, and types characters.") };
    if (!isMac && (e.key === "F4" || e.key === "Tab" || e.key === " ")) return { refused: t("{name} belongs to the system.", { name: `Alt+${e.key === " " ? "Space" : e.key}` }) };
    return { refused: isMac ? t("Option types special characters, so it cannot be used.") : t("Alt belongs to the system's menus, so it cannot be used.") };
  }
  if (e.metaKey && !isMac) return { refused: t("Keys with the Windows key belong to the system.") };
  const key = pressed(e, isMac)[0];
  const refused = refusal(key, isMac);
  if (refused) return { refused };
  return isKey(key, isMac) ? { key } : { refused: t("This key cannot be used.") };
}

/** The other command that has this key where `id` works, or null. */
export function takenBy(overrides: Overrides, id: string, key: string, isMac: boolean = IS_MAC): Shortcut | null {
  const at = byId.get(id)!.where;
  const keys = allKeys(overrides, isMac);
  return SHORTCUTS.find((s) => s.id !== id && meet(s.where, at) && (s.always?.includes(key) || keys.get(s.id)!.includes(key))) ?? null;
}

/**
 * Gives a command these keys, and takes them from any other command that has them where it works. A list that is the
 * default again is not kept, so that a later version's defaults reach it.
 */
export function withKeys(overrides: Overrides, id: string, keys: readonly string[], isMac: boolean = IS_MAC): Overrides {
  const at = byId.get(id)!.where;
  const next: Record<string, readonly string[]> = {};
  for (const s of SHORTCUTS) {
    const set = s.id === id ? [...new Set(keys)] : overrides[s.id];
    if (!set) continue;
    const left = s.id === id || !meet(s.where, at) ? set : set.filter((k) => !keys.includes(k));
    if (!sameKeys(left, defaultKeys(s, isMac))) next[s.id] = left;
  }
  return next;
}

// ---------- The changes in use ----------

// Last in the file: reading the stored changes needs everything above.
export const useShortcuts = create<ShortcutsState>(() => ({ overrides: readOverrides(loadSetting(STORAGE_KEY)) }));

export function setOverrides(overrides: Overrides): void {
  useShortcuts.setState({ overrides });
  saveSetting(STORAGE_KEY, JSON.stringify(overrides));
}
