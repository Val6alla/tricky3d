import { closeAnalysisView, isAnalysisOpen } from "./analysis/session";
import { deleteSelectedHole, isHollowOpen, selectHole, useHollow } from "./hollow/session";
import { useEffect } from "react";
import { clearOutline, finishPolygon, useOutline } from "./shape/outline";
import { hideLoose, keptWhileShown, shownLoose } from "./loose/pieces";
import { IS_MAC, blockedReason, featureById, runFeature } from "./features";
import { isMenuOpen } from "./menus/Menu";
import { dropPending } from "./measure/session";
import { bridgeEscape, isBridging } from "./repair/bridge";
import { isRepairing } from "./repair/session";
import type { Axis } from "./matrix";
import { useStore, type GizmoMode, type Vec3 } from "./store";
import { finishScale, nudgeSelection, rotateSelection } from "./transformTools";
import { useUi } from "./ui";
import { isLabelOpen, labelKey } from "./label/session";
import { viewport, type ViewPreset } from "./viewport/api";

type KeyPress = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">;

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

/** Gizmo tools for W / E / R. Move and Rotate share the combined gizmo, so W and E both pick it. */
const GIZMO_KEYS: Record<string, GizmoMode> = { w: "combined", e: "combined", r: "scale" };

/** With Ctrl (Cmd on macOS). */
const MOD_KEYS: Record<string, string> = {
  n: "file.new",
  o: "file.open",
  s: "file.save",
  z: "modify.undo",
  y: "modify.redo",
  c: "context.copy",
  v: "context.paste",
  a: "home.select-all",
  i: "home.invert-selection",
  d: "home.duplicate-count",
  f: "home.duplicate-fill",
  x: "home.duplicate-grid",
  b: "view.highlight-backfaces",
  e: "view.highlight-edges",
  p: "view.show-platform",
  l: "view.show-names",
  g: "view.highlight-triangles",
  m: "view.show-textures",
  h: "view.hide-selected",
  k: "analyze.collisions",
  q: "arrange.min-box",
  t: "modify.manipulate-mesh",
  arrowdown: "arrange.place-on-platform",
};

/** Cmd with these belongs to macOS (hide the app, minimize the window, quit), so there they need Control. */
const MAC_KEEPS = new Set(["h", "m", "q"]);

const MOD_SHIFT_KEYS: Record<string, string> = {
  z: "modify.redo",
  g: "view.always-show-gizmo",
  e: "file.export",
  p: "view.screenshot",
  h: "view.show-selected",
  m: "home.move",
  r: "home.rotate",
  s: "home.scale",
  o: "home.orient",
};

const PLAIN_KEYS: Record<string, string> = {
  delete: "context.delete",
  escape: "escape",
  f: "home.zoom-selected",
  f1: "home.zoom-area",
  f2: "home.rename",
  f5: "analyze.platform-statistics",
};

const SHIFT_KEYS: Record<string, string> = { c: "home.display-colour", r: "home.random-colours", n: "view.show-no-build" };

/** Moving the camera, and Find a command: the same while a part is repaired. */
const VIEW_KEYS: Record<string, string> = { q: "zoom-in", a: "zoom-out", h: "view.iso", s: "view.find-command", " ": "next-view" };

const NUDGE_KEYS: Record<string, Vec3> = {
  arrowleft: [-1, 0, 0],
  arrowright: [1, 0, 0],
  arrowdown: [0, -1, 0],
  arrowup: [0, 1, 0],
  pagedown: [0, 0, -1],
  pageup: [0, 0, 1],
};

/**
 * What a key press asks for: a feature id, "escape", "gizmo.<mode>", one of DIRECT's commands, or null when it is not a
 * shortcut. Undo and Redo step through the repair history in repair mode; most plain keys act on the working copy
 * there instead, see repairShortcut.
 */
export function shortcutFor(e: KeyPress, isMac: boolean, repairing = false): string | null {
  if (e.altKey) return null;
  const key = keyOf(e);
  // Cmd on macOS, Ctrl elsewhere; either is accepted everywhere.
  if (e.ctrlKey || e.metaKey) {
    if (e.shiftKey) return MOD_SHIFT_KEYS[key] ?? null;
    if (isMac && e.metaKey && MAC_KEEPS.has(key)) return null;
    if (repairing && key === "a") return "repair.select-all";
    if (repairing && key === "i") return "repair.select-toggle";
    return MOD_KEYS[key] ?? null;
  }
  if (key === " " && e.shiftKey) return "previous-view";
  if (repairing) return repairShortcut(key, e.shiftKey, isMac);
  if (key === "x" || key === "y" || key === "z") return `rotate.${e.shiftKey ? "-" : ""}${key}`;
  if (key in NUDGE_KEYS) return `move.${key}`;
  if (e.shiftKey) return SHIFT_KEYS[key] ?? null;
  if (isMac && key === "backspace") return "context.delete";
  if (key in GIZMO_KEYS) return `gizmo.${GIZMO_KEYS[key]}`;
  return PLAIN_KEYS[key] ?? VIEW_KEYS[key] ?? null;
}

const REPAIR_KEYS: Record<string, string> = {
  delete: "repair.remove-triangles",
  escape: "repair.select-none",
  f: "repair.zoom-selected",
  f1: "home.zoom-area",
  f5: "repair.select-triangle",
  f6: "repair.select-surface",
  f7: "repair.select-shell",
  f8: "repair.select-none",
  i: "repair-ctx.hide-triangles",
  v: "repair-ctx.show-triangles",
};

/**
 * Repair mode's plain keys: = (or +) and - grow and shrink the triangle selection, Del removes the selected triangles,
 * F5 to F7 pick the Triangle, Surface and Shell tools, Esc or F8 clears the selection, I hides it and V shows
 * everything, F zooms to it (to the part when none is selected). W, E and R pick no gizmo, and no key moves or turns
 * the part: it stays where it is while it is repaired. "+" and "-" are characters that some layouts type with Shift,
 * so Shift is allowed for them and for "=".
 */
function repairShortcut(key: string, shift: boolean, isMac: boolean): string | null {
  if (key === "=" || key === "+") return "repair-ctx.expand";
  if (key === "-") return "repair-ctx.shrink";
  if (shift) return null;
  if (isMac && key === "backspace") return "repair.remove-triangles";
  return REPAIR_KEYS[key] ?? VIEW_KEYS[key] ?? null;
}

const ZOOM_STEP = 1.25;
const VIEW_ORDER: ViewPreset[] = ["front", "right", "back", "left", "top", "bottom", "iso"];
let viewAt = VIEW_ORDER.length - 1;

function stepView(by: 1 | -1) {
  viewAt = (viewAt + by + VIEW_ORDER.length) % VIEW_ORDER.length;
  viewport.setViewPreset(VIEW_ORDER[viewAt]);
}

const rotateKey = (axis: Axis, degrees: number) => () => rotateSelection(axis, degrees);

/** Keys that run no ribbon or menu command. */
const DIRECT: Record<string, () => void> = {
  "zoom-in": () => viewport.zoomBy(ZOOM_STEP),
  "zoom-out": () => viewport.zoomBy(1 / ZOOM_STEP),
  "next-view": () => stepView(1),
  "previous-view": () => stepView(-1),
  "rotate.x": rotateKey(0, 90),
  "rotate.y": rotateKey(1, 90),
  "rotate.z": rotateKey(2, 90),
  "rotate.-x": rotateKey(0, -90),
  "rotate.-y": rotateKey(1, -90),
  "rotate.-z": rotateKey(2, -90),
  ...Object.fromEntries(Object.entries(NUDGE_KEYS).map(([key, by]) => [`move.${key}`, () => nudgeSelection(by)])),
};

/** Held, these go on; every other shortcut acts once a press, or a held toggle would flip on every repeat. */
const REPEATS = /^(modify\.undo|modify\.redo|repair-ctx\.(expand|shrink)|zoom-|move\.)/;

/**
 * Webview shortcuts that would reload the page (losing the scene), open find, turn on caret browsing, or print. Some
 * are ours too, such as F5 and Ctrl+Shift+G; see onKeyDown.
 * F12 and Ctrl+Shift+I are left alone so devtools still open in debug builds.
 */
export function isBrowserShortcut(e: KeyPress): boolean {
  const key = keyOf(e);
  if (key === "f5" || key === "f3" || key === "f7") return true;
  // Not with Alt: Ctrl+Alt is AltGr on Windows, which types characters.
  return (e.ctrlKey || e.metaKey) && !e.altKey && ["r", "f", "g", "p"].includes(key);
}

const TEXT_INPUTS = ["text", "search", "url", "tel", "email", "password", "number"];

/** Text fields keep the native Cut/Copy/Paste menu; nothing else gets the webview's page menu. */
function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return TEXT_INPUTS.includes(target.type);
  return target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
}

// Both run in the capture phase, so dialogs and inputs that stop events from bubbling cannot let these through.
function blockBrowserShortcut(e: KeyboardEvent) {
  if (isBrowserShortcut(e)) e.preventDefault();
}

function blockPageMenu(e: MouseEvent) {
  if (!isTextEntry(e.target)) e.preventDefault();
}

/**
 * True when the focused control uses this key itself: a text field takes typing, Delete, Esc and its
 * own Ctrl+Z (but not Save or Open, which mean nothing there), and a select takes plain letters for
 * type-ahead. Buttons take Space and sliders the arrows; every other shortcut keeps working after a click on one.
 */
function controlKeepsKey(e: KeyboardEvent, action: string): boolean {
  if (isTextEntry(e.target)) return action !== "file.save" && action !== "file.open";
  const plain = !e.ctrlKey && !e.metaKey;
  const steps = action.startsWith("move.");
  if (e.target instanceof HTMLSelectElement) return plain && (e.key.length === 1 || steps);
  // Space presses the focused button or ticks the box, and the arrows move a slider.
  if (e.target instanceof HTMLInputElement) return plain && (steps || e.key === " ");
  return e.key === " " && e.target instanceof HTMLButtonElement;
}

function onKeyDown(e: KeyboardEvent) {
  // A control that used the key marks it handled. Browser shortcuts arrive marked too, by blockBrowserShortcut
  // in the capture phase before any control sees them, so for those the mark says nothing and ours still run.
  if ((e.defaultPrevented && !isBrowserShortcut(e)) || e.isComposing) return;
  // Dialogs and open menus (the context menu included) handle their own keys (Esc closes them).
  if (useUi.getState().dialog !== null || isMenuOpen()) return;

  // Esc first goes back from a loose piece on show, and leaves everything else as it is.
  if (e.key === "Escape" && !isTextEntry(e.target) && shownLoose()) {
    e.preventDefault();
    hideLoose();
    return;
  }
  // Then it drops a Zoom to tool still waiting for its drag or click, then a measurement half made.
  if (e.key === "Escape" && useUi.getState().viewTool !== null) {
    e.preventDefault();
    useUi.getState().setViewTool(null);
    if (!useOutline.getState().done) clearOutline();
    return;
  }
  if (e.key === "Enter" && !isTextEntry(e.target) && finishPolygon()) {
    e.preventDefault();
    return;
  }
  if (e.key === "Escape" && dropPending()) {
    e.preventDefault();
    return;
  }
  // Label generation: Esc leaves Place label, then drops the selection; Delete removes the selected label.
  if (isLabelOpen() && !isTextEntry(e.target) && labelKey(e.key)) {
    e.preventDefault();
    return;
  }
  // Hollow: Delete removes the selected hole, Esc drops the selection.
  if (isHollowOpen() && !isTextEntry(e.target)) {
    if ((e.key === "Delete" || e.key === "Backspace") && deleteSelectedHole()) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape" && useHollow.getState().session?.selected) {
      e.preventDefault();
      selectHole(null);
      return;
    }
  }
  // Bridge a gap: Esc drops the edge picked first, then leaves the tool.
  if (e.key === "Escape" && !isTextEntry(e.target) && isBridging()) {
    e.preventDefault();
    bridgeEscape();
    return;
  }
  const action = shortcutFor(e, IS_MAC, isRepairing());
  if (!action || controlKeepsKey(e, action)) return;
  if (e.repeat && !REPEATS.test(action)) return;
  const store = useStore.getState();
  if (action === "context.delete" && keptWhileShown()) {
    e.preventDefault();
    return;
  }
  if (action === "context.delete" && store.selection.length === 0) return;
  // Likewise Del, = and - in repair mode do nothing while no triangle is selected.
  const feature = featureById(action);
  if (feature && blockedReason(feature) !== null) return;
  if (/^(move|rotate)\./.test(action) && (store.selection.length === 0 || blockedReason(featureById("home.move")!) !== null)) return;
  e.preventDefault();
  if (action === "escape") {
    // Esc steps back one tool at a time: Scale ends as one scale does (finishScale), the move and rotate tool goes
    // to Select, and Select clears the selection.
    if (store.gizmoMode === "scale") finishScale();
    else if (store.gizmoMode) store.setGizmoMode(null);
    else if (useUi.getState().panelTool) useUi.getState().setPanelTool(null);
    else if (isAnalysisOpen()) closeAnalysisView();
    else store.clearSelection();
  } else if (action.startsWith("gizmo.")) {
    store.setGizmoMode(action.slice("gizmo.".length) as GizmoMode);
  } else if (action in DIRECT) {
    DIRECT[action]();
  } else {
    runFeature(action);
  }
}

/** Global keyboard shortcuts, and the webview's own shortcuts and page menu switched off. Used once, in App. */
export function useKeyboardShortcuts() {
  useEffect(() => {
    window.addEventListener("keydown", blockBrowserShortcut, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("contextmenu", blockPageMenu, true);
    return () => {
      window.removeEventListener("keydown", blockBrowserShortcut, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("contextmenu", blockPageMenu, true);
    };
  }, []);
}
