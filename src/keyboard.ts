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
import { commandFor, isKeyFor, keyOf, type KeyPress } from "./shortcuts";
import { useStore, type GizmoMode, type Vec3 } from "./store";
import { finishScale, nudgeSelection, rotateSelection } from "./transformTools";
import { useUi } from "./ui";
import { isLabelOpen, labelKey } from "./label/session";
import { viewport, type ViewPreset } from "./viewport/api";

/** Move and turn by a key: the way along each axis. */
const NUDGES: Record<string, Vec3> = {
  "move.-x": [-1, 0, 0],
  "move.x": [1, 0, 0],
  "move.-y": [0, -1, 0],
  "move.y": [0, 1, 0],
  "move.-z": [0, 0, -1],
  "move.z": [0, 0, 1],
};

/**
 * What a key press asks for: a feature id, "escape", "gizmo.<mode>", one of DIRECT's commands, or null when it is not a
 * shortcut (src/shortcuts.ts). While a part is repaired most plain keys act on the working copy, and none moves or
 * turns the part: it stays where it is.
 */
export function shortcutFor(e: KeyPress, isMac: boolean, repairing = false): string | null {
  return commandFor(e, isMac, repairing);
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
  ...Object.fromEntries(Object.entries(NUDGES).map(([id, by]) => [id, () => nudgeSelection(by)])),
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
  const plain = !e.ctrlKey && !e.metaKey;
  if (isTextEntry(e.target)) return (plain && !/^F\d/.test(e.key)) || (action !== "file.save" && action !== "file.open");
  const steps = /^(Arrow|Page|Home|End)/.test(e.key);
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
  if (useUi.getState().dialog !== null || useUi.getState().help !== null || isMenuOpen()) return;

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
  if (e.key === "Escape" && dropPending()) {
    e.preventDefault();
    return;
  }
  // Label generation: Esc leaves Place label, then drops the selection; Delete removes the selected label.
  const cancels = e.key === "Escape";
  const removes = isKeyFor("context.delete", e) || (e.key === "Backspace" && commandFor(e, IS_MAC, false) === null);
  if (isLabelOpen() && !isTextEntry(e.target) && (cancels || removes) && labelKey(cancels)) {
    e.preventDefault();
    return;
  }
  // Hollow: Delete removes the selected hole, Esc drops the selection.
  if (isHollowOpen() && !isTextEntry(e.target)) {
    if (removes && deleteSelectedHole()) {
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
  if (action === "finish-outline") {
    if (finishPolygon()) e.preventDefault();
    return;
  }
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
