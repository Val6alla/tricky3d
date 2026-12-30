// Every ribbon button, File-menu item and context-menu item comes from FEATURES below. To ship a
// feature, give it a run() and set status: "ready".
import type { LucideIcon } from "lucide-react";
import {
  Activity, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignVerticalJustifyCenter, AppWindow, ArrowUpToLine, Compass, Construction, FileCode, Printer, Sheet, SunDim, AlignStartVertical, ArrowBigUp, ArrowDownLeft, ArrowDownToDot, ArrowDownToLine,
  ArrowDownUp, ArrowLeftRight, ArrowUpFromLine, Axis3d, BadgeInfo, Ban, Blend, Blocks, Box, Boxes, Bridge, Brush,
  Camera, ChartArea, Check, CheckCheck, ChevronsDownUp, CircleDashed, CircleDot, CircleFadingPlus, CircleHelp, CirclePlus, CircleSmall, ClipboardList, ClipboardPaste, Combine, Contrast, Copy, CopyCheck, CopyPlus, CopyX,
  Crosshair, Cuboid, Cylinder, Dices, Diff, Dot, DraftingCompass, Drill, Eraser, Expand, Eye, EyeOff, FileAxis3d,
  FileClock, FileOutput, FilePen, FilePlus, FileSearch, FileSliders, FileText, Focus, FolderOpen,
  FolderOutput, Fullscreen, Gem, Globe, Grid2x2, Grid3x2, Grid3x3, Group, HandGrab, Hexagon, Images,
  Info, IterationCcw, Keyboard, Languages, Layers, Layers2, LayoutDashboard, LayoutGrid,
  LayoutTemplate, Library, LibraryBig, Link, Link2, List, ListChecks, ListFilter, ListOrdered, LocateFixed, MapPin,
  MessageSquareWarning, Minimize, Minimize2, MousePointer2, Move, Move3d, MoveDiagonal2, Network, OctagonAlert,
  Package, PackageMinus, PackageOpen, PackagePlus, PaintBucket, Paintbrush, Palette, PanelBottom, PanelLeft,
  PanelRight, PanelsTopLeft, PanelTop, PenLine, PenTool, Pencil, Play, Plus, Proportions, Pyramid, QrCode,
  RectangleHorizontal, Redo2, RefreshCcw, Rotate3d, Rows3, Ruler, RulerDimensionLine, Save, SaveAll, Scale3d, Scan,
  ScanLine, ScanSearch, Scissors, ScissorsLineDashed, ScrollText, Search, Settings, Settings2, Shapes, Shrink,
  SlidersHorizontal, Spline, SplinePointer, Split, Square, SquareArrowDown, SquareArrowOutUpRight, SquareCheckBig,
  SquareDashed, SquareMinus, SquarePlus, SquareSquare, SquareStack, Sparkles,
  SquareX, SquaresIntersect, SquaresUnite, Stamp, SwatchBook, Tag, Tags, Target, TextCursorInput, Timer, TimerOff, ToggleLeft, Droplet,
  FlipHorizontal2, LockOpen, Trash, Triangle, TriangleAlert, TriangleDashed, TriangleRight, Type, Undo2, Ungroup, Unlink, Unlink2, VectorSquare,
  WandSparkles, WavesHorizontal, Waypoints, Wrench, X,
} from "lucide-react";
import { browserOnly, confirmDiscard, exportMany, exportSelection, importPart, importSeparate, openFile, saveProject, saveProjectAs } from "./io/files";
import { exitApp } from "./io/exit";
import type { ExportType } from "./io/ipc";
import { recentRows, useRecent } from "./io/recent";
import { boundsOf, unionBounds, type Bounds } from "./mesh";
import { acceptBoolean, CLOSE_BOOLEAN_FIRST, closeBooleanMode, isBooleanOpen, openBooleanMode, zoomToBooleanPart } from "./boolean/session";
import { useBoolean, type BooleanState, type BooleanTool } from "./boolean/store";
import { meshOperationRunning, mergePartsCommand, openCutDialog, openFreeCut, splitShellsCommand, WAIT_MESSAGE } from "./ops/meshOps";
import { IS_MAC, navigationHint, toggleKey } from "./platform";
import { shortcutText } from "./shortcuts";
import {
  CLOSE_REPAIR_FIRST,
  SELECT_TRIANGLES_FIRST,
  canRedoRepair,
  canUndoRepair,
  closeRepair,
  expandSelection,
  extractSelection,
  invertSelection,
  isRepairing,
  redoRepair,
  requestApply,
  runAction,
  selectAll,
  selectAt,
  selectNone,
  selectedBounds,
  showHiddenTriangles,
  showSelectionInfo,
  shrinkSelection,
  startRepair,
  undoRepair,
  workingCopyBounds,
} from "./repair/session";
import { ensureMeshChecks } from "./repair/badges";
import {
  addPoint,
  addTriangle,
  batchRepair,
  bridgeGap,
  closeHolesCurved,
  cutSurfaces,
  damageWarnings,
  editRepairScripts,
  extractSelectedShells,
  extractShellsByHand,
  findOverlaps,
  fixSelfIntersections,
  hideTriangles,
  invertShells,
  mergeDuplicatePoints,
  moveNodes,
  offsetHoleEdge,
  problemCounts,
  refineTriangles,
  removeDegenerate,
  removeDuplicateFaces,
  removeProblemAreas,
  removeTinyShells,
  runRepairScript,
  selectByCriteria,
  shellList,
  wrapSurface,
} from "./repair/home";
import { openCleanSeams } from "./repair/seams";
import { useRepair, type RepairState } from "./repair/store";
import { CLOSE_LIBRARY_FIRST, closePartLibrary, createPart, isLibraryOpen, openPartLibrary } from "./library/session";
import {
  applyLabelMode,
  CLOSE_LABEL_FIRST,
  closeLabelMode,
  isLabelOpen,
  labelHistory,
  labelRedo,
  labelUndo,
  openLabelMode,
  pickLabelTool,
  placeKind,
  zoomToLabel,
  zoomToLabelPart,
} from "./label/session";
import type { LabelState } from "./label/store";
import { closeAnalysisView, closeShownAnalysis, isAnalysisOpen, newAnalysis, shownAnalysis } from "./analysis/session";
import type { AnalysisKind } from "./analysis/types";
import { interlockingTest, openCollisions } from "./analysis/collisions";
import { closeModes } from "./modes";
import { isZoneSelection, toggleZones } from "./plates/zones";
import { autoArrange } from "./plates/session";
import type { LabelKind } from "./label/types";
import type { AlignHow, DuplicateMode } from "./arrange/types";
import { openGenerateShell } from "./shell/session";
import { topicOf } from "./help/topics";
import { openHollow } from "./hollow/session";
import { applyManipulate, closeManipulate, invertParts, isManipulateOpen, openManipulate } from "./modify/session";
import { openMirror, openShear } from "./modify/transforms";
import { LODS, setLevelOfDetail } from "./lod/copies";
import { dismissLoose, keptWhileShown, onLooseRow, removeLoose, repairLoose, toggleLoose } from "./loose/pieces";
import { OUTLINE_HINTS } from "./shape/outline";
import { convertUnits, moveFrontLeft, startMatch } from "./arrange/fit";
import { alignParts, layFlatAuto, openDuplicate, openMinBox, openOrient, startLayFlat } from "./arrange/session";
import { openPack, PACK_METHODS, type PackMethod } from "./arrange/pack";
import { GROUP_ICONS, toolIcon } from "./measure/icons";
import { CLOSE_MEASURE_FIRST, closeMeasure, currentTool, isMeasureOpen, openMeasure, pickMeasureTool } from "./measure/session";
import type { MeasureState } from "./measure/store";
import { GROUP_LABELS, TOOLS, describe, nextClickText, type MeasureTool, type ToolGroup } from "./measure/tools";
import type { ActionId, EditTool, SelectTool } from "./repair/types";
import { canRedo, canUndo, useStore, type AppState, type Part, type Tool, type Vec3, type ViewSettings } from "./store";
import { centreOnPlatform, placeOnPlatform, startTransform } from "./transformTools";
import { copyScreenshot, saveScreenshot } from "./report/session";
import { openShapeTool } from "./shape/session";
import { groupNames, randomColours, ungroupSelected } from "./order/session";
import { NO_COLOURS, nextShown } from "./texture/paint";
import { colouredTargets, mayDropColours, toggleColours } from "./texture/session";
import { toast, useUi, type ViewTool } from "./ui";
import { viewport, type ViewPreset, type ZoomTarget } from "./viewport/api";
import { LANGUAGES, language, mid, msg, setLanguage, t, tn } from "./texts";

/**
 * "repair" is the contextual ribbon tab shown in repair mode, "repair-context" the repair right-click menu, "boolean"
 * the contextual tab of Boolean operations, "library" the Part library's, "measure" the Measurement tab, and "quick" the
 * quick-action strip at the bottom of the right panel.
 */
export type TabId =
  | "file"
  | "home"
  | "analyze"
  | "modify"
  | "arrange"
  | "view"
  | "settings"
  | "help"
  | "context"
  | "repair"
  | "repair-context"
  | "boolean"
  | "manipulate"
  | "library"
  | "measure"
  | "label"
  | "analysis"
  | "quick";
export type FeatureStatus = "ready" | "soon";

export interface Feature {
  id: string;
  /** "file" is the File dropdown menu; "context" entries appear only in the part context menu. */
  tab: TabId;
  group: string;
  label: string;
  icon: LucideIcon;
  /** For a menu (an entry that other entries name as `parent`) this is derived from its children. */
  status: FeatureStatus;
  run?: () => void;
  /** Id of the menu entry this item appears in. Items with a parent are not rendered directly in the group. */
  parent?: string;
  /**
   * A split button: the button itself runs, and its arrow opens these rows, built when it opens (Undo and Redo list
   * the steps they would take back or bring back).
   */
  dropdown?: () => (Feature | "-")[];
  /** A menu row whose submenu is built when it opens (File › Recent files), instead of from entries naming it as parent. */
  submenu?: () => (Feature | "-")[];
  /** One sentence for the tooltip and status bar. */
  hint?: string;
  /** The hint of the moment, where it is put together when shown; without it, `hint` in the current language. */
  hintNow?: () => string;
  /** What else people call it: Find a command searches these after the names. */
  otherWords?: string;
  /** The command in src/shortcuts.ts whose key runs it; its key is shown beside it (shortcutOf). */
  keys?: string;
  /** The group's caption, with an arrow that opens this menu, instead of a button (the Edit group). */
  caption?: boolean;
  /** Large buttons show a big icon with the label underneath. Default "small". */
  size?: "large" | "small";
  /** Pressed state for toggles (projection, shading, show platform...). */
  isActive?: (s: AppState) => boolean;
  /** Pressed state for repair mode toggles (the select tools), from the repair store. */
  repairActive?: (r: RepairState) => boolean;
  /** Pressed state for Boolean operations' viewport tools, from the Boolean store. */
  booleanActive?: (b: BooleanState) => boolean;
  /** Pressed while this Zoom to tool waits for its drag or click (the UI store's viewTool). */
  viewTool?: ViewTool;
  /** Pressed state for Measure mode's tools, from the measure store. */
  measureActive?: (m: MeasureState) => boolean;
  /** Pressed state for label generation's tools, from the label store. */
  labelActive?: (l: LabelState) => boolean;
  /** Repair mode: greyed out and not runnable while no triangle of the working copy is selected. */
  needsTriangles?: boolean;
  /** Repair context menu: acts on the triangle under the cursor; greyed out when the menu did not open on one. */
  underCursor?: boolean;
  /**
   * A main-document command that cannot work while repair mode or Boolean operations is open, because it would change
   * the parts the mode works on or shows a right-panel section the mode's panel replaces: greyed out then.
   */
  outsideRepair?: boolean;
  /** Acts on the loose piece whose row was right-clicked in the parts tree. */
  onRow?: boolean;
  /** How many selected parts it works on at least; Find a command greys it out while fewer are selected. */
  needs?: 1 | 2;
  /** Why it cannot do anything for the parts selected now; it is greyed out then. */
  unavailable?: (s: AppState) => string | null;
  /** Makes new triangles, which have no colours from the file: asks first when a selected part has some. */
  rebuilds?: boolean;
}

/** A ribbon tab. A contextual tab shows only in its mode, after the others, set apart and with an icon. */
export interface RibbonTab {
  id: TabId;
  label: string;
  contextual?: boolean;
  icon?: LucideIcon;
}

export const TABS: RibbonTab[] = [
  { id: "home", label: msg("Home") },
  { id: "analyze", label: msg("Analyze") },
  { id: "modify", label: msg("Modify") },
  { id: "arrange", label: msg("Arrange") },
];

/** The contextual tab of repair mode. Entering repair mode selects it (src/repair/session.ts). */
export const REPAIR_TAB: RibbonTab = { id: "repair", label: msg("Repair"), contextual: true, icon: Wrench };

/** The contextual tab of Boolean operations. Modify › Boolean selects it (src/boolean/session.ts). */
export const BOOLEAN_TAB: RibbonTab = { id: "boolean", label: msg("Boolean operations"), contextual: true, icon: SquaresUnite };

/** The contextual tab of Manipulate mesh on a part. Modify › Manipulate mesh selects it (src/modify/session.ts). */
export const MANIPULATE_TAB: RibbonTab = { id: "manipulate", label: msg("Mesh manipulation"), contextual: true, icon: SplinePointer };

/** The contextual tab of the Part library. Home › Part library selects it (src/library/session.ts). */
export const LIBRARY_TAB: RibbonTab = { id: "library", label: msg("Part library"), contextual: true, icon: Library };

/** The contextual tab of Measure. Home › Measure and Analyze › Measure select it (src/measure/session.ts). */
export const MEASURE_TAB: RibbonTab = { id: "measure", label: msg("Measurement"), contextual: true, icon: Ruler };

/** The contextual tab of label generation. Generate label › any kind selects it (src/label/session.ts). */
export const LABEL_TAB: RibbonTab = { id: "label", label: msg("Label generation"), contextual: true, icon: Tag };

/** The contextual tab of an analysis on show. Picking an analysis in the parts tree selects it (src/analysis/session.ts). */
export const ANALYSIS_TAB: RibbonTab = { id: "analysis", label: msg("Part analysis"), contextual: true, icon: ChartArea };

/** The tabs the ribbon shows: the fixed ones, and the open mode's contextual tab after them. */
export function ribbonTabs(
  repairing: boolean,
  booleanOpen = false,
  libraryOpen = false,
  measureOpen = false,
  labelOpen = false,
  analysisOpen = false,
  manipulating = false,
): RibbonTab[] {
  if (repairing) return [...TABS, REPAIR_TAB];
  if (manipulating) return [...TABS, MANIPULATE_TAB];
  if (booleanOpen) return [...TABS, BOOLEAN_TAB];
  if (libraryOpen) return [...TABS, LIBRARY_TAB];
  if (labelOpen) return [...TABS, LABEL_TAB];
  if (measureOpen) return [...TABS, MEASURE_TAB];
  return analysisOpen ? [...TABS, ANALYSIS_TAB] : TABS;
}

/** Every contextual tab, for listing where commands are. */
export const contextualTabs = (): RibbonTab[] => [REPAIR_TAB, MANIPULATE_TAB, BOOLEAN_TAB, LIBRARY_TAB, MEASURE_TAB, LABEL_TAB, ANALYSIS_TAB];

export const DEFAULT_TAB: TabId = "home";

/** The tab the ribbon shows: the selected one while it is on show, else the default (Repair after repair mode). */
export function shownTab(selected: TabId, tabs: readonly RibbonTab[]): TabId {
  return tabs.some((t) => t.id === selected) ? selected : DEFAULT_TAB;
}

// ---------------------------------------------------------------------------------------------
// Commands that appear in more than one place (ribbon, Cuts panel, context menu). Every placement
// shares the same function, defined once here.

const cut = openCutDialog;
const boolean = openBooleanMode;
const splitShells = () => void splitShellsCommand();
const generateShell = openGenerateShell;
const SHELL_HINT = msg("Make a hollow, slimmer or fuller version of the selected part as a new part.");
const HOLLOW_HINT = msg("Hollow the selected part for resin printing: set the wall, see the cavity, place drain holes, apply.");
const mergeParts = () => void mergePartsCommand();

export { IS_MAC };

const store = () => useStore.getState();
const ui = () => useUi.getState();

/**
 * New project and Open leave repair mode first, asking about its changes; they stop when it stays open. The window
 * stays live while confirmDiscard waits for a save, so New asks once more at the end about a repair started
 * meanwhile (Open does the same in src/io/files.ts before the file replaces the project).
 */
async function newProject() {
  if ((await closeModes()) && (await confirmDiscard()) && (await closeModes())) store().newProject();
}

async function openProject() {
  if (await closeModes()) await openFile();
}

/**
 * In repair mode Undo and Redo step through the repair session's own history; the main one waits until it ends. In
 * Boolean operations they wait too: they would bring back or take away parts in the lists.
 */
function undo() {
  if (isBooleanOpen()) {
    toast(CLOSE_BOOLEAN_FIRST);
    return;
  }
  if (isLabelOpen()) {
    labelUndo();
    return;
  }
  if (isRepairing()) {
    if (canUndoRepair()) undoRepair();
    else toast(t("Nothing to undo."));
    return;
  }
  if (canUndo(store())) store().undo();
  else toast(t("Nothing to undo."));
}

function copyParts() {
  const n = store().copySelected();
  toast(n === 0 ? `${t(NEEDS_PART)}.` : n === 1 ? t("Copied 1 part.") : t("Copied {n} parts.", { n }));
}

async function pasteParts() {
  const ids = store().pasteClipboard();
  if (ids.length === 0) {
    toast(t("Nothing to paste. Copy a part first."));
    return;
  }
  await ensureMeshChecks(ids);
}

function redo() {
  if (isBooleanOpen()) {
    toast(CLOSE_BOOLEAN_FIRST);
    return;
  }
  if (isLabelOpen()) {
    labelRedo();
    return;
  }
  if (isRepairing()) {
    if (canRedoRepair()) redoRepair();
    else toast(t("Nothing to redo."));
    return;
  }
  if (canRedo(store())) store().redo();
  else toast(t("Nothing to redo."));
}

/** How many steps the Undo and Redo arrows list. */
export const HISTORY_ROWS = 15;

/**
 * The labels of the steps Undo (or Redo) would take, next one first: repair mode's own steps while it is open, none
 * in Boolean operations (they wait until it closes), else the project's.
 */
export function historyLabels(kind: "undo" | "redo"): string[] {
  if (isBooleanOpen()) return [];
  if (isLabelOpen()) return labelHistory(kind);
  const session = useRepair.getState().session;
  if (session) return kind === "undo" ? session.past.map((p) => p.label).reverse() : session.future.map((p) => p.label);
  const history = store().history;
  return kind === "undo" ? history.past.map((e) => e.label).reverse() : history.future.map((e) => e.label);
}

/** Undo or Redo `count` steps at once, as one click on a row of the arrow's list. */
function repeatHistory(kind: "undo" | "redo", count: number) {
  const current = () => (isRepairing() ? useRepair.getState().session : isLabelOpen() ? labelHistory(kind).length : store().history);
  for (let i = 0; i < count; i++) {
    const before = current();
    if (kind === "undo") undo();
    else redo();
    // Stop at a step that did not go through (a run in progress, nothing left).
    if (current() === before) break;
  }
}

/** The Undo or Redo arrow's rows: one per step, the newest first; a row takes back (or brings back) it and the ones above. */
export function historyMenu(kind: "undo" | "redo"): Feature[] {
  const labels = historyLabels(kind).slice(0, HISTORY_ROWS);
  const undoing = kind === "undo";
  const icon = kind === "undo" ? Undo2 : Redo2;
  if (labels.length === 0) {
    const label = isBooleanOpen() ? CLOSE_BOOLEAN_FIRST : undoing ? t("Nothing to undo.") : t("Nothing to redo.");
    return [{ id: `home.${kind}.none`, tab: "home", group: msg("History"), label, icon, status: "ready", run: () => toast(label) }];
  }
  return labels.map((label, i) => ({
    id: `home.${kind}.step-${i + 1}`,
    tab: "home",
    group: msg("History"),
    label: undoing ? t("Undo {label}", { label: t(label) }) : t("Redo {label}", { label: t(label) }),
    icon,
    status: "ready",
    hint: i === 0 ? (undoing ? t("Undo this change.") : t("Redo this change.")) : undoing ? tn("Undo this change and the one after it.", "Undo this change and the {n} after it.", i) : tn("Redo this change and the one before it.", "Redo this change and the {n} before it.", i),
    run: () => repeatHistory(kind, i + 1),
  }));
}

/** Home › Platform statistics: the Platform overview dialog, which measures the parts in Rust as it opens. */
function openPlatformStats() {
  if (browserOnly(t("Platform statistics"))) return;
  if (store().parts.length === 0) toast(t("There are no parts on the platform."));
  else ui().openDialog({ kind: "platform-stats" });
}

const move = () => startTransform("translate");
const rotate = () => startTransform("rotate");
const scale = () => startTransform("scale");

const zoomTo = (target: ZoomTarget) => () => viewport.zoomTo(target);

/** The status bar's tool while Zoom to › Area or Point waits for its drag or click. */
export const VIEW_TOOLS: Record<ViewTool, Tool> = {
  "zoom-area": { name: msg("Zoom to area"), hint: msg("Drag a rectangle in the view to zoom into it. Esc cancels.") },
  "zoom-point": { name: msg("Zoom to point"), hint: msg("Click a point on a part: the view centres on it and turns around it from now on. Esc cancels.") },
  "cut-points": { name: msg("Cut plane"), hint: msg("Click three points on a part: the cut plane goes through them. Esc cancels.") },
  "cut-face": { name: msg("Cut plane"), hint: msg("Click a face of a part: the cut plane lies along it, at the distance you type. Esc cancels.") },
  "cut-polygon": { name: msg("Free cut"), hint: OUTLINE_HINTS["cut-polygon"] },
  "cut-rectangle": { name: msg("Free cut"), hint: OUTLINE_HINTS["cut-rectangle"] },
  "cut-circle": { name: msg("Free cut"), hint: OUTLINE_HINTS["cut-circle"] },
  "match-parallel": { name: msg("Match a part"), hint: msg("Click a face of the part to move, then a face of the reference part: the faces turn the same way. Esc cancels.") },
  "match-opposite": { name: msg("Match a part"), hint: msg("Click a face of the part to move, then a face of the reference part: the faces turn to each other. Esc cancels.") },
  "match-stack": { name: msg("Match a part"), hint: msg("Click a face of the part to move, then a face of the reference part: the first lies on the second, point on point. Esc cancels.") },
  "lay-flat": { name: msg("Lay flat"), hint: msg("Click a face of a part: the part turns so that face lies on the platform. Esc cancels.") },
};

/** Zoom to › Area and Point: the next drag or click in the view does it (src/viewport/picking.ts); a second click stops. */
const viewTool = (tool: ViewTool) => () => ui().setViewTool(ui().viewTool === tool ? null : tool);

const viewFrom = (preset: ViewPreset) => () => viewport.setViewPreset(preset);
const setView = (patch: Partial<ViewSettings>) => () => store().setView(patch);

/** Hidden zones cannot stay selected: nothing on the screen would show what the next command works on. */
const flipZones = () => {
  const s = store();
  s.setView({ showZones: !s.view.showZones });
  s.select(s.selection);
};
const flipPlatform = () => store().setView({ showPlatform: !store().view.showPlatform });
const flipAxes = () => store().setView({ showAxes: !store().view.showAxes });
const flipRulers = () => store().setView({ showRulers: !store().view.showRulers });

/**
 * While Always show gizmo is on, a picked move and rotate tool looks the same as Select, so turning the setting off
 * drops that tool too and the gizmo hides at once. Scale stays; turning the setting on changes no tool.
 */
function flipGizmo() {
  const on = !store().view.alwaysShowGizmo;
  store().setView({ alwaysShowGizmo: on });
  if (!on && store().gizmoMode === "combined") store().setGizmoMode(null);
}

function selectedParts(s: AppState): Part[] {
  const ids = new Set(s.selection);
  return s.parts.filter((p) => ids.has(p.id));
}

function selectionCentre(s: AppState): Vec3 | null {
  const b = unionBounds(selectedParts(s).map((p) => boundsOf(p.mesh, p.matrix)));
  if (!b) return null;
  return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
}

function duplicateSelection() {
  store().duplicateParts(store().selection);
}

function packingSettings() {
  const ids = store().selection;
  if (ids.length === 0) toast(`${t(NEEDS_PART)}.`);
  else ui().openDialog({ kind: "packing-settings", ids: [...ids] });
}

function renameSelection() {
  const sel = store().selection;
  if (sel.length > 0) ui().openDialog({ kind: "rename", partId: sel[sel.length - 1] });
}

function deleteSelection() {
  if (keptWhileShown()) return;
  const locked = store().deleteParts(store().selection);
  if (locked > 0) toast(t("{n} locked part(s) were not deleted.", { n: locked }), "warn");
}

function centreViewHere() {
  // The context menu stores the world point under the cursor; from elsewhere, use the selection's centre.
  const point = ui().contextMenu?.point ?? selectionCentre(store());
  if (point) viewport.centreOn(point);
}

function invertPartSelection() {
  const s = store();
  const chosen = new Set(s.selection);
  s.select(s.parts.filter((p) => !chosen.has(p.id)).map((p) => p.id), "replace");
}

/** One undo step, although some parts hide while others show. */
function invertVisibility() {
  const s = store();
  s.patchEach(new Map(s.parts.map((p) => [p.id, { visible: !p.visible }])), msg("Invert part visibility"));
}

const flipTriangles3d = () => store().setView({ shading: store().view.shading === "shaded-edges" ? "shaded" : "shaded-edges" });

function toggleSelectedTransparent() {
  const s = store();
  const sel = selectedParts(s);
  if (sel.length > 0) s.setPartsTransparent(s.selection, !sel.every((p) => p.transparent));
}

function hideUnselected() {
  const s = store();
  const keep = new Set(s.selection);
  s.setPartsVisible(s.parts.filter((p) => !keep.has(p.id)).map((p) => p.id), false);
}

function showAll() {
  const s = store();
  s.patchParts(
    s.parts.map((p) => p.id),
    { visible: true, transparent: false },
    msg("Show all"),
  );
}

// ---------------------------------------------------------------------------------------------
// Repair mode. src/repair/session.ts does the work; the Repair tab and the repair context menu share these.

const REPAIR_HINT = msg("Repair the selected part: find and fix holes, flipped triangles and other problems.");

/** Home › Repair, the quick strip and the part context menu. A running Cut or Split would replace the part under it. */
function repairPart() {
  if (meshOperationRunning()) toast(WAIT_MESSAGE);
  else startRepair();
}

const repair = () => useRepair.getState();

const pickTool = (tool: SelectTool) => () => repair().setSelectTool(tool);
const toolIs = (tool: SelectTool) => (r: RepairState) => r.selectTool === tool && r.editTool === null;
/** Move nodes and Cut surfaces are pressed while they hold the viewport's clicks. */
const editIs = (tool: EditTool) => (r: RepairState) => r.session !== null && r.editTool === tool;
const repairAction = (id: ActionId) => () => void runAction(id);

const removeTriangles = repairAction("remove_selected_triangles");
const flipTriangles = repairAction("flip_selected_triangles");
const extractCopy = () => void extractSelection(false);
const extractSeparate = () => void extractSelection(true);

function pickScript() {
  if (isRepairing()) ui().openDialog({ kind: "repair-script-picker" });
}

function zoomToBox(box: Bounds | null) {
  if (box) viewport.zoomToBounds(box);
}

/** Zoom to › Part (A): the working copy. */
const zoomToPart = () => zoomToBox(workingCopyBounds());
/** Zoom to › Selected (F): the selected triangles, or the working copy when none is selected. */
const zoomToTriangles = () => zoomToBox(selectedBounds() ?? workingCopyBounds());

/** "Add this triangle / surface / shell to selection": that region around the triangle the context menu opened on. */
const addUnderCursor = (tool: SelectTool) => () => {
  const triangle = ui().contextMenu?.triangle;
  if (typeof triangle === "number") selectAt(triangle, "add", tool);
};

/** "Remove this triangle / surface / shell from selection". */
const dropUnderCursor = (tool: SelectTool) => () => {
  const triangle = ui().contextMenu?.triangle;
  if (typeof triangle === "number") selectAt(triangle, "remove", tool);
};

function showHidden() {
  toast(showHiddenTriangles() ? t("All triangles shown.") : t("No triangles are hidden."));
}

const orbitHint = () => navigationHint(IS_MAC);
/** A tool of the status bar whose hint is put together from whole sentences, in the language of the moment. */
const hinted = (name: string, ...hints: (() => string)[]): Tool => ({
  name,
  get hint() {
    return hints.map((hint) => hint()).join(" ");
  },
});
/** Box selection in repair mode (src/viewport/picking.ts). */
const boxHint = () => t("A box dragged from empty space selects the triangles facing you (Shift adds, {key} toggles).", { key: toggleKey(IS_MAC) });

/** The status bar's tool in repair mode: the select tool picked under Repair › Select. */
export const REPAIR_TOOLS: Record<SelectTool, Tool> = {
  triangle: hinted(msg("Repair: Triangle"), () => t("Click a triangle to select it, Shift+click to add or remove it."), boxHint, orbitHint),
  surface: hinted(msg("Repair: Surface"), () => t("Click a triangle to select its surface up to the View tab's tolerance angle, Shift+click to add or remove it."), boxHint, orbitHint),
  shell: hinted(msg("Repair: Shell"), () => t("Click a triangle to select its shell, Shift+click to add or remove it."), boxHint, orbitHint),
  area: hinted(msg("Repair: Area"), () => t("Drag a rectangle anywhere to select the triangles facing you (Shift adds, {key} toggles).", { key: toggleKey(IS_MAC) }), orbitHint),
  brush: hinted(msg("Repair: Brush"), () => t("Drag across the working copy to select the triangles under the pointer (Shift adds, {key} toggles).", { key: toggleKey(IS_MAC) }), orbitHint),
};

/** The status bar's tool while Move nodes, Cut surfaces or Bridge a gap holds the viewport's clicks. */
export const EDIT_TOOLS: Record<EditTool, Tool> = {
  "move-nodes": hinted(msg("Repair: Move nodes"), () => t("Point at the surface to find the nearest point; drag it to move it in the view's plane, Esc to stop."), orbitHint),
  cut: hinted(msg("Repair: Cut surfaces"), () => t("Click points on the surface; the line between them follows it. Execute cut in the panel cuts the surface open along it."), orbitHint),
  bridge: hinted(msg("Repair: Bridge a gap"), () => t("Click a lit open edge, then the one across the gap, to join them. Esc drops the first edge, then leaves the tool."), orbitHint),
};

// ---------------------------------------------------------------------------------------------
// Boolean operations. src/boolean/session.ts does the work.

const pickBooleanTool = (tool: BooleanTool) => () => useBoolean.getState().setTool(tool);
const booleanToolIs = (tool: BooleanTool) => (b: BooleanState) => b.tool === tool;

/** The status bar's tool in Boolean operations. */
export const BOOLEAN_TOOLS: Record<BooleanTool, Tool> = {
  select: hinted(msg("Boolean: Select"), () => t("Click a part to select it in its list."), orbitHint),
  "zoom-area": hinted(msg("Boolean: Zoom to area"), () => t("Drag a rectangle around the area to zoom into."), orbitHint),
};

/** Why a "this triangle" entry cannot run: the repair context menu did not open on a triangle. */
export const PICK_TRIANGLE_FIRST = msg("Right-click a triangle to use this.");

// ---------------------------------------------------------------------------------------------
// Label generation. src/label/session.ts does the work.

const LABEL_HINTS: Record<LabelKind, string> = {
  text: msg("Raise text from the selected part's surface or sink it in. Click on the part where it goes."),
  image: msg("Raise a picture's dark parts from the selected part's surface or sink them in."),
  tag: msg("Add a tag with text that stands out from the selected part on a thin bridge, to break off after printing."),
  list: msg("Make one copy of the selected part per list entry, each labelled with its entry: running numbers or a CSV column."),
};

/** Generate label › a kind: label generation for the selected part, placing that kind first. */
const label = (kind: LabelKind) => () => openLabelMode(kind);
const kindIs = (kind: LabelKind) => (l: LabelState) => l.session?.kind === kind;

// ---------------------------------------------------------------------------------------------
// Measure mode. src/measure/session.ts does the work; the tools come from src/measure/tools.ts.

const MEASURE_HINT = msg("Measure distances, angles, radii and wall thickness on the parts.");

/** Home › New analysis ▸ a kind, and the Analyze tab's buttons: the same command. */
const analysis = (kind: AnalysisKind) => () => newAnalysis(kind);

const ANALYSIS_HINTS: Record<AnalysisKind, string> = {
  standard: msg("Position, size, volume, mesh counts, damage and mesh quality of the selected part."),
  gravity: msg("Where the centre of gravity of the selected part is, marked in the view."),
  shadow: msg("The area the selected part covers seen from straight above. Needs a closed, sound part."),
  support: msg("Estimate the support the selected part needs below its overhangs."),
  skin: msg("Colour the nearly flat surfaces of the selected part: facing up green, facing down red, with their areas."),
  wall: msg("Colour the selected part by how thick its walls are, and test whether too much of it is too thin."),
  compare: msg("Colour two parts by how far each surface is from the other's, with the largest and average distances."),
  removability: msg("Check that every body of the selected part can be lifted straight up without hitting another, and show the trapped ones."),
};

const COLLISIONS_HINT = msg("Check which parts cross or come too close, and keep checking as they move.");

/** Part analysis › Zoom to part. */
function zoomToAnalysisPart() {
  const found = shownAnalysis();
  if (found) zoomToBox(boundsOf(found.part.mesh, found.part.matrix));
}

const ORIENT_HINT = msg("Find the best way for the selected part to stand: least support area, lowest height or smallest footprint.");

const DUPLICATE_HINTS: Record<DuplicateMode, string> = {
  "in-place": msg("Make copies of the selected parts right on top of them."),
  fill: msg("Fill the platform with copies of the selected parts, as many as fit."),
  grid: msg("Make copies of the selected parts in rows along X, Y and Z."),
};

const duplicate = (mode: DuplicateMode) => () => openDuplicate(mode);

const PACK_HINT = msg("Arrange the parts on the platform in as little room as possible, by one of five methods.");

const PACK_HINTS: Record<PackMethod, string> = {
  "bounding-box": msg("Pack the parts' boxes, unturned: the fastest, least tight."),
  scanline2d: msg("Lay the parts out in one layer on the platform by their real outline, turned about Z."),
  scanline3d: msg("Stack the parts by their real shape, each where its top ends lowest."),
  "true-shape-2d": msg("Like Scanline, but looks for up to the time you set for the order and turns that take the least of the platform's depth."),
  "monte-carlo": msg("Shake the parts into the gaps, seeded, keeping the packing height low; follows each part's priority and rotation."),
};

/** The packing methods: [name in the id, method, icon], in the reference's order. */
const PACK_ENTRIES: [string, string, LucideIcon][] = [
  ["pack-box", "bounding-box", Box],
  ["pack-2d", "scanline2d", LayoutDashboard],
  ["pack-3d", "scanline3d", Boxes],
  ["pack-monte-carlo", "monte-carlo", Dices],
  ["pack-gravity", "gravity", ArrowDownToLine],
  ["pack-true-shape-2d", "true-shape-2d", Shapes],
  ["pack-true-shape-3d", "true-shape-3d", Cuboid],
];
const align = (how: AlignHow) => () => void alignParts(how);

/** Align › Align parts to each other: [how, label, icon, hint]. Front is the platform's near edge. */
const ALIGN_TO_EACH_OTHER: [AlignHow, string, LucideIcon, string][] = [
  ["left", msg("Left"), AlignStartVertical, msg("Line up the parts' left sides (smallest X).")],
  ["right", msg("Right"), AlignEndVertical, msg("Line up the parts' right sides (largest X).")],
  ["front", msg("Front"), AlignStartHorizontal, msg("Line up the parts' front sides (smallest Y).")],
  ["back", msg("Back"), AlignEndHorizontal, msg("Line up the parts' back sides (largest Y).")],
  ["bottom", msg("Bottom"), ArrowDownToLine, msg("Line up the parts' bottoms (smallest Z).")],
  ["top", msg("Top"), ArrowUpToLine, msg("Line up the parts' tops (largest Z).")],
  ["centre-x", msg("Centre X"), AlignCenterVertical, msg("Line up the parts' centres in X.")],
  ["centre-y", msg("Centre Y"), AlignCenterHorizontal, msg("Line up the parts' centres in Y.")],
  ["centre-z", msg("Centre Z"), AlignVerticalJustifyCenter, msg("Line up the parts' centres in Z.")],
];

/** Align › Align to the platform. */
const ALIGN_TO_PLATFORM: [AlignHow, string, LucideIcon, string][] = [
  ["platform-centre", msg("Centre on platform"), Target, msg("Move the selection as a group to the middle of the platform in X and Y.")],
  ["origin", msg("Move to origin"), ArrowDownLeft, msg("Move the selection as a group so its box starts at the platform's origin, on the platform.")],
  ["drop", msg("Drop onto platform"), ArrowDownToLine, msg("Move each selected part down or up so its lowest point is on the platform.")],
];

/** The tab's six dropdowns; Wall thickness and 3-point angle are buttons of their own. */
const MENU_GROUPS: ToolGroup[] = ["point", "edge", "circle", "circle3", "sphere4", "surface"];

const measureToolIs = (id: string) => (m: MeasureState) => m.session?.tool === id;
const groupIs = (group: ToolGroup) => (m: MeasureState) => TOOLS.some((t) => t.group === group && t.id === m.session?.tool);

/** What to pick, then what is measured: each line is a text of its own. */
const hintOfTool = (tool: MeasureTool) => describe(tool).map((line) => t(line)).join(" ");

/** The tools of a group, in a dropdown (`parent`) or as buttons of their own. */
function toolEntries(group: ToolGroup, parent?: string): Entry[] {
  return TOOLS.filter((t) => t.group === group).map((t) => ({
    id: `measure.${t.id}`,
    label: t.label,
    icon: toolIcon(t),
    status: "ready",
    run: () => pickMeasureTool(t.id),
    ...(parent ? { parent } : { size: "large" as const }),
    measureActive: measureToolIs(t.id),
    hint: describe(t).join(" "),
    hintNow: () => hintOfTool(t),
  }));
}

/** The status bar's tool in Measure mode: the tool picked, and what to click next. */
export function measureStatus(m: MeasureState): Tool | null {
  if (!m.session) return null;
  const tool = currentTool();
  return { name: t("Measure: {tool}", { tool: t(tool.label) }), hint: [nextClickText(tool, m.session.picks.length, m.session.points.length), t("Esc starts it again."), orbitHint()].join(" ") };
}

// ---------------------------------------------------------------------------------------------
// Export. Every entry point (ribbon, File menu, right-click, Ctrl+E) runs the same command: the options step, then
// the system's save dialog listing every format tricky3D writes (src/io/files.ts exportParts). The formats still to
// come are listed under File › More export formats.

const EXPORT_HINT = msg("Save the selected parts, or every visible part, as STL, 3MF, OBJ, PLY, AMF, OFF, VRML, X3D, 3DS or GTS.");
const EXPORT_AS_HINT = msg("Save the selected parts, or every visible part, as STL, 3MF, OBJ, PLY, AMF, OFF, VRML, X3D, 3DS or GTS. Opens on this type.");
const AUTOSAVE_HINT =
  msg("Save the open project every few minutes into tricky3D's own folder, never over your file. After a crash, tricky3D offers the latest one when it starts.");
const SAVE_HINT = msg("Save the whole project as a tricky3D project file (.3mf). For an STL or another mesh file, use Export.");

const lodHint = (lod: number) => t("Draw with {lod}% of the triangles. Clicks, measures, tools and exports use the whole part.", { lod });

/** Settings › Language: each language by its own name, so that anyone finds theirs again. */
const languageRows = (): Feature[] =>
  LANGUAGES.map(({ id, name }) => ({
    id: `view.language-${id}`,
    tab: "settings",
    group: "tricky3D",
    label: name,
    icon: Languages,
    status: "ready",
    isActive: () => language() === id,
    run: () => void setLanguage(id),
  }));

// ---------------------------------------------------------------------------------------------
// The registry. Array order is display order; a tab shows its groups in order of first appearance.
// Inside a menu, `group` names the section, and the menu draws a separator where it changes.

type Entry = Omit<Feature, "tab" | "group"> & { group?: string };

function group(tab: TabId, name: string, entries: Entry[]): Feature[] {
  return entries.map((e) => ({ ...e, tab, group: e.group ?? name }));
}

// ---------------------------------------------------------------------------------------------
// Commands that sit in more than one place, defined once: each placement adds its id, its size or its menu, so the
// same command always runs the same function under the same name and shortcut.

type Command = Omit<Entry, "id">;

const cmd = (label: string, icon: LucideIcon, run: () => void, hint: string, more: Partial<Command> = {}): Command => ({ label, icon, status: "ready", run, hint, ...more });
const needs = (count: 1 | 2, command: Command): Command => ({ ...command, needs: count });
const soon = (label: string, icon: LucideIcon): Command => ({ label, icon, status: "soon" });
/** Tools that make new triangles. */
const rebuilds = (command: Command): Command => ({ ...command, rebuilds: true });
const BIG = { size: "large" } as const;
const MAIN = { outsideRepair: true } as const;
/** The last group of a tab: tricky3D's own commands, after everything the reference has. */
const MORE = msg("More tools");

const SAVE = cmd(msg("Save"), Save, saveProject, SAVE_HINT, { keys: "file.save" });
const UNDO = cmd(msg("Undo"), Undo2, undo, msg("Undo the last change. The arrow lists the recent changes, to undo several at once."), { dropdown: () => historyMenu("undo"), keys: "modify.undo" });
const REDO = cmd(msg("Redo"), Redo2, redo, msg("Redo the change you undid. The arrow lists the changes you can redo."), { dropdown: () => historyMenu("redo"), keys: "modify.redo" });

const SELECT_ALL = cmd(msg("Select all parts"), SquareCheckBig, () => store().select(store().parts.map((p) => p.id), "replace"), msg("Select every part."), { ...MAIN, keys: "home.select-all" });
const DESELECT_ALL = cmd(msg("Deselect all"), SquareX, () => store().clearSelection(), msg("Select no part."), MAIN);
const INVERT_SELECTION = cmd(msg("Invert selection"), ToggleLeft, invertPartSelection, msg("Select the parts that are not selected, and no others."), { ...MAIN, keys: "home.invert-selection" });
const RENAME = needs(1, cmd(msg("Rename"), Pencil, renameSelection, msg("Give the part a new name."), { keys: "home.rename" }));
const REMOVE = needs(1, cmd(msg("Remove"), Trash, deleteSelection, msg("Remove the selected parts. Locked parts stay."), { ...MAIN, keys: "context.delete" }));
const COPY = needs(1, cmd(msg("Copy"), Copy, copyParts, msg("Copy the selected parts to the clipboard."), { ...MAIN, keys: "context.copy" }));
const PASTE = cmd(msg("Paste"), ClipboardPaste, () => void pasteParts(), msg("Paste the copied parts beside the originals."), { ...MAIN, keys: "context.paste" });

const openOrder = (kind: "rename-pattern" | "select-by-property" | "display-colour" | "group") => () => ui().openDialog({ kind });
const SELECT_BY_PROPERTY = cmd(msg("Select by property"), ListFilter, openOrder("select-by-property"), msg("Select the parts that fit a rule: name, size, volume, shells, triangles, damage or group."), MAIN);
const GROUP_PARTS = needs(1, cmd(msg("Group selected parts"), Group, openOrder("group"), msg("List the selected parts together under a name in the parts tree."), MAIN));
const TO_WORKSPACE = soon(msg("Copy selection to workspace"), SquarePlus);
const NO_BUILD_ZONE = needs(1, cmd(msg("Set to no-build zone"), Ban, toggleZones, msg("Turn the selected parts into room that packing keeps clear and exports leave out, or back into parts."), { ...MAIN, isActive: isZoneSelection }));
const DISPLAY_COLOUR = needs(1, cmd(msg("Change display colour"), Paintbrush, openOrder("display-colour"), msg("Pick the colour the selected parts are drawn in."), { ...MAIN, keys: "home.display-colour" }));
const RANDOM_COLOURS = cmd(msg("Randomize display colours"), Dices, () => randomColours(), msg("Give each selected part, or every part, a colour of its own."), { ...MAIN, keys: "home.random-colours" });
const RENAME_PATTERN = needs(1, cmd(msg("Rename by pattern"), TextCursorInput, openOrder("rename-pattern"), msg("Name the selected parts from a pattern: a number, their old name, group or size."), MAIN));
const groupOfSelection = (s: AppState) => { const names = groupNames(s.parts.filter((p) => s.selection.includes(p.id))); return names.length === 1 ? names[0] : null; };
const NOT_IN_A_GROUP = msg("Select parts of one group first");

const ADD_PART = cmd(msg("Add part"), PackagePlus, () => void importPart(), msg("Add parts from mesh files."));
const PART_LIBRARY = cmd(msg("Part library"), Library, () => void openPartLibrary(), msg("Add a shape, grid, screw, nut, gear, QR code, mathematical solid or test part, made to the values you set."));
const PLATFORM_STATS = cmd(msg("Platform statistics"), Sheet, openPlatformStats, msg("List every part with its size, volume and mesh counts, and the platform's packing density."), { ...MAIN, keys: "analyze.platform-statistics" });
const PLATFORM_SIZE = cmd(msg("Platform size…"), Proportions, () => ui().openDialog({ kind: "platform" }), msg("Set the build platform's width, depth and height in mm."));

const REPAIR = needs(1, cmd(msg("Repair part"), Wrench, repairPart, REPAIR_HINT, MAIN));
const RUN_REPAIR_SCRIPT = needs(1, cmd(msg("Run repair script"), Play, () => void runRepairScript(), msg("Pick a repair script and run it on the selected part.")));

const SKIN = needs(1, cmd(msg("Upskins and downskins"), ArrowDownToDot, analysis("skin"), ANALYSIS_HINTS.skin, MAIN));
const GRAVITY = needs(1, cmd(msg("Centre of gravity"), Crosshair, analysis("gravity"), ANALYSIS_HINTS.gravity, MAIN));
const STANDARD = needs(1, cmd(msg("Standard analysis"), ClipboardList, analysis("standard"), ANALYSIS_HINTS.standard, MAIN));
const SHADOW = needs(1, cmd(msg("Shadow area"), SunDim, analysis("shadow"), ANALYSIS_HINTS.shadow, MAIN));
const SUPPORT_VOLUME = needs(1, cmd(msg("Support volume"), Construction, analysis("support"), ANALYSIS_HINTS.support, MAIN));
const WALL = needs(1, cmd(msg("Wall thickness"), RulerDimensionLine, analysis("wall"), ANALYSIS_HINTS.wall, MAIN));
const COMPARE = needs(1, cmd(msg("Compare"), Diff, analysis("compare"), ANALYSIS_HINTS.compare, MAIN));
const MEASURE = cmd(msg("Measure"), Ruler, () => openMeasure(), MEASURE_HINT);
const wallAtPoint = () => openMeasure("wall");
const COLLISIONS = cmd(msg("Collision detection"), OctagonAlert, openCollisions, COLLISIONS_HINT, { ...MAIN, keys: "analyze.collisions" });
const INTERLOCK = cmd(msg("Interlocking test"), Link2, () => void interlockingTest(), msg("Test whether the selected parts (or all shown parts) can be lifted out upwards one after another without hitting each other."), MAIN);
const LIFT_OUT = needs(1, cmd(msg("Check Z-removability"), ArrowUpFromLine, analysis("removability"), ANALYSIS_HINTS.removability, MAIN));

const CUT = rebuilds(needs(1, cmd(msg("Plane cut"), Scissors, cut, msg("Cut the selected parts in two along a plane."), { ...MAIN, otherWords: "pins groove joint split" })));
const BOOLEAN = rebuilds(needs(2, cmd(msg("Boolean"), SquaresUnite, boolean, msg("Unite the selected parts, subtract some from the others, or keep what they share."), MAIN)));
const SPLIT_SHELLS = rebuilds(needs(1, cmd(msg("Split shells into parts"), Split, splitShells, msg("Make each separate shell its own part."), { ...MAIN, otherWords: "separate loose parts" })));
const EXTRACT_SHELLS = needs(1, cmd(msg("Extract shells manually"), PackageOpen, () => void extractShellsByHand(), msg("Open repair with the Shell tool: pick the shells, then Extract parts."), MAIN));
const MERGE = rebuilds(needs(2, cmd(msg("Merge selected parts"), Combine, mergeParts, msg("Put the selected parts into one part without changing the geometry."), { ...MAIN, otherWords: "join combine" })));
const MIRROR = needs(1, cmd(msg("Mirror"), ArrowLeftRight, openMirror, msg("Flip the selected parts across a plane in X, Y or Z."), MAIN));
const INVERT = rebuilds(needs(1, cmd(msg("Invert"), ArrowDownUp, () => void invertParts("invert"), msg("Turn every triangle of the selected parts the other way."))));
const INVERT_NEGATIVE = rebuilds(needs(1, cmd(msg("Turn inside-out shells back"), IterationCcw, () => void invertParts("invert-negative"), msg("Turn the closed shells of the selected parts whose volume is negative."))));
const SHEAR = needs(1, cmd(msg("Shear"), MoveDiagonal2, openShear, msg("Lean the selected parts: move points along one axis in proportion to another."), MAIN));
const SHELL = rebuilds(needs(1, cmd(msg("Generate shell"), Cylinder, generateShell, SHELL_HINT, MAIN)));
const HOLLOW = rebuilds(needs(1, cmd(msg("Hollow"), Droplet, openHollow, HOLLOW_HINT, MAIN)));

const LABEL_TEXT = rebuilds(needs(1, cmd(msg("Text"), Type, label("text"), LABEL_HINTS.text, MAIN)));
const LABEL_IMAGE = rebuilds(needs(1, cmd(msg("Image"), Stamp, label("image"), LABEL_HINTS.image, MAIN)));
const LABEL_TAG = rebuilds(needs(1, cmd(msg("Tag"), Tags, label("tag"), LABEL_HINTS.tag, MAIN)));
const LABEL_LIST = rebuilds(needs(1, cmd(msg("Text from list"), ListOrdered, label("list"), LABEL_HINTS.list, MAIN)));

const Z_COMP = rebuilds(needs(1, cmd(msg("Z-comp"), ChevronsDownUp, () => openManipulate("zcomp"), msg("Move the surfaces facing down up a little, to make up for a printer that cures too deep."))));
const MANIPULATE = rebuilds(needs(1, cmd(msg("Manipulate mesh"), SplinePointer, () => openManipulate("reduce"), msg("Reduce, smooth, refine or remesh the triangles of the selected part, or move a selected surface. Each tool is a tab in the right panel."), { keys: "modify.manipulate-mesh" })));
const REDUCE = rebuilds(needs(1, cmd(msg("Reduce triangles"), Minimize2, () => openManipulate("reduce"), msg("Use fewer, larger triangles within a deviation you set."))));
const REFINE = rebuilds(needs(1, cmd(msg("Refine triangle mesh"), Grid3x3, () => void refineTriangles(), msg("Split each selected triangle, or every triangle, into four."))));
const SMOOTH = cmd(msg("Smooth triangles"), WavesHorizontal, repairAction("smooth_triangles"), msg("Move each point inside the selection, or of the whole part, to the average of its neighbours."));
const REMESH = rebuilds(needs(1, cmd(msg("Remesh"), LayoutGrid, () => openManipulate("remesh"), msg("Rebuild the surface, or the selected triangles, with new, even triangles."))));
const OFFSET = rebuilds(needs(1, cmd(msg("Offset"), Expand, () => openManipulate("offset"), msg("Move the selected triangles along their normals, with a smooth transition if you like."))));
const EXTRUDE = rebuilds(needs(1, cmd(msg("Extrude"), ArrowBigUp, () => openManipulate("extrude"), msg("Move a selected surface out or in, with new side walls or stretching the triangles round it."))));
const OFFSET_HOLES = rebuilds(needs(1, cmd(msg("Offset hole edges"), CircleFadingPlus, () => openManipulate("holes"), msg("Grow a band of new triangles from each hole's edge, as far as you set."))));

const MOVE = needs(1, cmd(msg("Move"), Move, move, msg("Move the selected parts."), { ...MAIN, keys: "home.move" }));
const ROTATE = needs(1, cmd(msg("Rotate"), Rotate3d, rotate, msg("Rotate the selected parts."), { ...MAIN, keys: "home.rotate" }));
const SCALE = needs(1, cmd(msg("Scale"), Scale3d, scale, msg("Resize the selected parts by a factor or to a size."), { ...MAIN, keys: "home.scale" }));
const ORIENT = needs(1, cmd(msg("Orient"), Compass, openOrient, ORIENT_HINT, { ...MAIN, keys: "home.orient" }));
const MIN_BOX = needs(1, cmd(msg("Minimize bounding box"), Minimize, openMinBox, msg("Turn each selected part so its box is as small as it gets, about Z only or about all axes."), { ...MAIN, keys: "arrange.min-box" }));
const ALIGN_PLATFORM_TO_PART = soon(msg("Align platform to part"), SquareArrowDown);
const PUT_ON_PLATFORM = needs(1, cmd(msg("Put on platform"), ArrowDownToLine, placeOnPlatform, msg("Drop the selection so it rests on the platform."), { ...MAIN, keys: "arrange.place-on-platform" }));
const SAME_POSITION = needs(1, cmd(msg("Same position"), Copy, duplicate("in-place"), DUPLICATE_HINTS["in-place"], { ...MAIN, keys: "home.duplicate-count" }));
const FILL_VOLUME = needs(1, cmd(msg("Fill by build volume"), Grid3x2, duplicate("fill"), DUPLICATE_HINTS.fill, { ...MAIN, keys: "home.duplicate-fill" }));
const FILL_COUNT = needs(1, cmd(msg("Fill by total count"), Rows3, duplicate("grid"), DUPLICATE_HINTS.grid, { ...MAIN, keys: "home.duplicate-grid" }));
const PACK_COMMANDS: [string, Command][] = PACK_ENTRIES.map(([name, method, icon]) => {
  const m = PACK_METHODS.find((p) => p.value === method);
  const label = m?.label ?? name;
  return [name, m?.soon ? soon(label, icon) : cmd(label, icon, () => openPack(method as PackMethod), PACK_HINTS[method as PackMethod], MAIN)];
});
const AUTO_ARRANGE = cmd(msg("Auto-arrange"), Sparkles, () => void autoArrange(), msg("Pack every shown part in one click with the packing method used last. What does not fit goes onto more platforms."), MAIN);
const PLATFORMS = cmd(msg("Platforms…"), SquareStack, () => ui().openDialog({ kind: "plates" }), msg("Add, name, remove and show the project's platforms, and move parts from one to another."), MAIN);
const ADD_ZONE = cmd(msg("Add no-build zone…"), Ban, () => ui().openDialog({ kind: "zone" }), msg("Add a box that packing keeps clear, such as round a clamp or a bad spot of the screen."), MAIN);
const PACKING_SETTINGS = needs(1, cmd(msg("Packing settings…"), Blocks, packingSettings, msg("Set the selected parts' packing priority, permitted rotation and position lock."), MAIN));

const SHOW_ALL = cmd(msg("Show all parts"), Eye, showAll, msg("Show every part, none transparent."));
const HIDE_ALL = cmd(msg("Hide all parts"), EyeOff, () => store().setPartsVisible(store().parts.map((p) => p.id), false), msg("Hide every part."));
const INVERT_VISIBILITY = cmd(msg("Invert part visibility"), ToggleLeft, invertVisibility, msg("Hide the parts that show and show the hidden ones."));
const SHOW_SELECTED = needs(1, cmd(msg("Show selected parts"), Eye, () => store().setPartsVisible(store().selection, true), msg("Show the selected parts again."), { keys: "view.show-selected" }));
const HIDE_SELECTED = needs(1, cmd(msg("Hide selected parts"), EyeOff, () => store().setPartsVisible(store().selection, false), msg("Hide the selected parts."), { keys: "view.hide-selected" }));
const TRANSPARENT = needs(1, cmd(msg("Make selected parts transparent"), Blend, toggleSelectedTransparent, msg("See through the selected parts, or make them solid again.")));
const HIDE_UNSELECTED = cmd(msg("Hide unselected parts"), EyeOff, hideUnselected, msg("Hide every part that is not selected."));
const HIGHLIGHT_TRIANGLES = cmd(msg("Highlight triangles"), Triangle, flipTriangles3d, msg("Draw the edges of the triangles (polygons) on the parts, or stop."), { otherWords: "polygons wireframe mesh edges", keys: "view.highlight-triangles", isActive: (s) => s.view.shading === "shaded-edges" });
const SHOW_TEXTURE = needs(1, cmd(msg("Show texture and colour"), Palette, toggleColours, msg("Draw the selected parts with the colours and pictures of their file, or in their part colour."), {
  otherWords: "textures colors material picture",
  keys: "view.show-textures",
  isActive: (s) => { const { ids, show } = nextShown(s.parts, s.selection); return ids.length > 0 && !show; },
  unavailable: (s) => (s.selection.length > 0 && nextShown(s.parts, s.selection).ids.length === 0 ? NO_COLOURS : null),
}));

const ZOOM_EVERYTHING = cmd(msg("Everything"), Fullscreen, zoomTo("everything"), msg("Fit the platform and all parts in the view."));
const ZOOM_PLATFORM = cmd(msg("Platform"), Scan, zoomTo("platform"), msg("Fit the build platform in the view."));
const ZOOM_PARTS = cmd(msg("All parts"), ScanSearch, zoomTo("parts"), msg("Fit all parts in the view."));
const ZOOM_SELECTED = needs(1, cmd(msg("Selected"), Focus, zoomTo("selected"), msg("Fit the selected parts in the view."), { keys: "home.zoom-selected" }));
const ZOOM_AREA = cmd(msg("Area"), ScanLine, viewTool("zoom-area"), msg("Drag a rectangle in the view to zoom into it."), { viewTool: "zoom-area", keys: "home.zoom-area" });
const ZOOM_POINT = cmd(msg("Point"), LocateFixed, viewTool("zoom-point"), msg("Click a point on a part: the view centres on it and turns around it from now on."), { viewTool: "zoom-point" });

const EXPORT = cmd(msg("Export…"), FileOutput, () => void exportSelection(), EXPORT_HINT, { keys: "file.export" });
const exportAs = (label: string, type: ExportType, stl?: "binary" | "ascii") => cmd(label, FileAxis3d, () => void exportSelection({ type, ...(stl ? { stl } : {}) }), EXPORT_AS_HINT);

/** File › Export part and the right-click menu's Export part: a row per format, then tricky3D's own. */
const EXPORT_ROWS: Entry[] = [
  { id: "file.export-3mf", ...exportAs(msg("as 3MF"), "3mf") },
  { id: "file.export-stl", ...exportAs(msg("as STL"), "stl", "binary") },
  { id: "file.export-stl-ascii", ...exportAs(msg("as STL (ASCII)"), "stl", "ascii") },
  { id: "file.export-color-stl", ...soon(msg("as Colour STL"), FileAxis3d) },
  { id: "file.export-gts", ...exportAs(msg("as GTS"), "gts") },
  { id: "file.export-amf", ...exportAs(msg("as AMF"), "amf") },
  { id: "file.export-x3d", ...exportAs(msg("as X3D"), "x3d") },
  { id: "file.export-3ds", ...exportAs(msg("as 3DS"), "3ds") },
  { id: "file.export-compressed", ...soon(msg("as compressed mesh"), FileAxis3d) },
  { id: "file.export-obj", ...exportAs(msg("as Wavefront OBJ"), "obj") },
  { id: "file.export-ply", ...exportAs(msg("as PLY"), "ply") },
  { id: "file.export-vrml", ...exportAs(msg("as VRML"), "wrl") },
  { id: "file.export-binvox", ...soon(msg("as BINVOX"), FileAxis3d) },
  { id: "file.export-formlabs", ...soon(msg("as Formlabs"), FileAxis3d) },
  { id: "file.export-slice", ...soon(msg("as Slice"), Layers) },
  { id: "file.part-library", ...soon(msg("Add to part library"), LibraryBig), group: msg("Library") },
  { id: "file.export-off", ...exportAs(msg("as OFF"), "off"), group: "tricky3D" },
  { id: "file.export", ...EXPORT, group: "tricky3D" },
  { id: "file.batch-export", ...cmd(msg("Export many parts at once"), FolderOutput, () => void exportMany(), msg("Write one file per part, named by a pattern, each exactly where it sits.")), group: "tricky3D" },
];

/** The Edit group: Save, Undo and Redo, and on the four main tabs its caption opens the Edit menu. */
function editGroup(tab: TabId, menu = true): Feature[] {
  const at = (name: string) => `${tab}.${name}`;
  const parent = at("edit");
  return group(tab, msg("Edit"), [
    { id: at("save"), ...SAVE },
    { id: at("undo"), ...UNDO },
    { id: at("redo"), ...REDO },
    ...(menu
      ? [
          { id: parent, label: msg("Edit"), icon: Pencil, status: "ready", caption: true, hint: msg("Select, rename, remove, copy and paste parts.") } as Entry,
          { id: at("select-all"), ...SELECT_ALL, parent, group: msg("Select") },
          { id: at("deselect-all"), ...DESELECT_ALL, parent, group: msg("Select") },
          { id: at("invert-selection"), ...INVERT_SELECTION, parent, group: msg("Select") },
          { id: at("select-by-property"), ...SELECT_BY_PROPERTY, parent, group: msg("Select") },
          { id: at("group-parts"), ...GROUP_PARTS, parent, group: msg("Select") },
          { id: at("copy-to-workspace"), ...TO_WORKSPACE, parent, group: msg("Select") },
          { id: at("no-build-zone"), ...NO_BUILD_ZONE, parent, group: msg("Select") },
          { id: at("rename"), ...RENAME, parent, group: msg("Name and colour") },
          { id: at("display-colour"), ...DISPLAY_COLOUR, parent, group: msg("Name and colour") },
          { id: at("random-colours"), ...RANDOM_COLOURS, parent, group: msg("Name and colour") },
          { id: at("remove"), ...REMOVE, parent, group: msg("Remove") },
          { id: at("copy"), ...COPY, parent, group: msg("Clipboard") },
          { id: at("paste"), ...PASTE, parent, group: msg("Clipboard") },
        ]
      : []),
  ]);
}

/** Zoom to, the same on every main tab: it reads down Everything, Platform, All parts, then Selected, Area, Point. */
function zoomGroup(tab: TabId): Feature[] {
  return group(tab, msg("Zoom to"), [
    { id: `${tab}.zoom-everything`, ...ZOOM_EVERYTHING },
    { id: `${tab}.zoom-platform`, ...ZOOM_PLATFORM },
    { id: `${tab}.zoom-parts`, ...ZOOM_PARTS },
    { id: `${tab}.zoom-selected`, ...ZOOM_SELECTED },
    { id: `${tab}.zoom-area`, ...ZOOM_AREA },
    { id: `${tab}.zoom-point`, ...ZOOM_POINT },
  ]);
}

function collisionGroup(tab: TabId, [collisions, interlock, liftOut]: [string, string, string]): Feature[] {
  return group(tab, msg("Collision and interlocking"), [
    { id: collisions, ...COLLISIONS, ...BIG },
    { id: interlock, ...INTERLOCK, ...BIG },
    { id: liftOut, ...LIFT_OUT, ...BIG },
  ]);
}

function labelMenu(parent: string, [text, image, tag, list]: [string, string, string, string]): Entry[] {
  return [
    { id: parent, label: msg("Generate label"), icon: Tag, status: "ready", ...BIG, hint: msg("Put text, a picture or a tag on the selected part.") },
    { id: text, ...LABEL_TEXT, parent },
    { id: image, ...LABEL_IMAGE, parent },
    { id: tag, ...LABEL_TAG, parent },
    { id: list, ...LABEL_LIST, parent },
  ];
}

const INCH_TO_MM = needs(1, cmd(msg("Inch to mm"), Ruler, () => convertUnits("inch"), msg("The part was drawn in inches: make it 25.4 times larger. Several parts keep their places to each other."), MAIN));
const MM_TO_INCH = needs(1, cmd(msg("mm to inch"), Ruler, () => convertUnits("mm"), msg("The part was scaled from inches once too often: make it 25.4 times smaller."), MAIN));
const LAYERS = needs(1, cmd(msg("Slice analysis"), ChartArea, () => ui().openDialog({ kind: "layers" }), msg("Chart how much area each layer of the selected parts has.")));
const PERFORATION = rebuilds(needs(1, cmd(msg("Add perforation"), Drill, () => openShapeTool("perforation"), msg("Put a pattern of holes through the selected parts' walls."), MAIN)));
const BASE_PLATE = rebuilds(needs(1, cmd(msg("Generate base plate"), RectangleHorizontal, () => openShapeTool("base-plate"), msg("Make a flat plate under the selected parts, on its own or joined with them."), MAIN)));

function unitsMenu(parent: string): Entry[] {
  return [
    { id: parent, label: msg("Convert units"), icon: Ruler, status: "ready", ...BIG, hint: msg("Put right a part whose file was read in the wrong unit.") },
    { id: `${parent}-inch`, ...INCH_TO_MM, parent },
    { id: `${parent}-mm`, ...MM_TO_INCH, parent },
  ];
}

function duplicateMenu(parent: string, [same, fill, grid]: [string, string, string]): Entry[] {
  return [
    { id: parent, label: msg("Duplicate"), icon: CopyPlus, status: "ready", ...BIG, hint: msg("Copy the selected parts: in place, filling the platform, or in a grid.") },
    { id: same, ...SAME_POSITION, parent },
    { id: fill, ...FILL_VOLUME, parent },
    { id: grid, ...FILL_COUNT, parent },
  ];
}

/** The seven packing methods, in the reference's order: a row each under Home › Pack, a button each on Arrange. */
function packEntries(tab: TabId): Entry[] {
  return PACK_COMMANDS.map(([name, command]) => ({ id: `${tab}.${name}`, ...command }));
}

const CLEAN_SEAMS = needs(1, cmd(msg("Clean jagged seams…"), Layers2, () => void openCleanSeams(), msg("Before a repair: sink a small body a little under a larger one where their surfaces nearly coincide, so joining them leaves no small teeth.")));
const moreRepairs = (entries: Entry[]): Entry[] => entries.map((e) => ({ ...e, parent: "repair-ctx.more" }));

export const FEATURES: Feature[] = [
  // File menu ---------------------------------------------------------------------------------
  ...group("file", msg("Project"), [
    { id: "file.new", label: msg("New project"), icon: FilePlus, status: "ready", run: newProject, keys: "file.new", hint: msg("Start over with an empty platform.") },
    { id: "file.open", label: msg("Open project…"), icon: FolderOpen, status: "ready", run: openProject, keys: "file.open", hint: msg("Open a project, or a mesh file as a new project.") },
  ]),
  ...group("file", msg("Save"), [
    { id: "file.save", ...SAVE, label: msg("Save project (.3mf)") },
    { id: "file.save-as", label: msg("Save project as (.3mf)…"), icon: SaveAll, status: "ready", run: saveProjectAs, hint: msg("Save the project as a tricky3D project file (.3mf) under a new name.") },
  ]),
  ...group("file", msg("Part"), [
    { id: "file.import", ...ADD_PART, label: msg("Add part…") },
    { id: "file.preview", ...soon(msg("File preview browser"), FileSearch) },
    { id: "file.split-large", ...soon(msg("Split large STL file…"), Split) },
  ]),
  ...group("file", msg("Library and export"), [
    { id: "file.import-cad", ...soon(msg("Import CAD file as mesh…"), DraftingCompass) },
    { id: "file.library", ...PART_LIBRARY },
    { id: "file.export-menu", label: msg("Export part"), icon: FileOutput, status: "ready", hint: EXPORT_HINT },
    { id: "file.export-project", ...soon(msg("Export project to STL"), FolderOutput) },
  ]),
  ...group("file", msg("Export formats"), EXPORT_ROWS.map((e): Entry => ({ ...e, parent: "file.export-menu" }))),
  ...group("file", msg("Recent"), [
    {
      id: "file.recent",
      label: msg("Recent"),
      icon: FileClock,
      status: "ready",
      submenu: () => recentRows(useRecent.getState().files),
      hint: msg("Open one of the last ten files you opened, imported or saved."),
    },
  ]),
  ...group("file", msg("Screenshot"), [
    { id: "view.screenshot", ...cmd(msg("Screenshot to clipboard"), Camera, () => void copyScreenshot(), msg("Copy a picture of the 3D view, to paste into a message or a document.")), keys: "view.screenshot" },
    { id: "file.screenshot-save", ...cmd(msg("Save screenshot"), Images, () => void saveScreenshot(), msg("Save a picture of the 3D view as a PNG file.")) },
    { id: "file.screenshot-print", ...soon(msg("Print screenshot"), Printer) },
    { id: "file.configure-printer", ...soon(msg("Configure printer"), Settings2) },
  ]),
  ...group("file", msg("Exit"), [{ id: "file.exit", ...cmd(msg("Exit"), X, () => void exitApp(), msg("Close tricky3D. Asks first about work not yet applied or saved.")) }]),
  ...group("file", "tricky3D", [
    { id: "file.add-test-cube", ...cmd(msg("Add test cube"), Box, () => store().addTestCube(), msg("Add a 20 mm cube to the platform.")) },
    { id: "file.import-options", label: msg("Import options…"), icon: FileSliders, status: "ready", run: () => ui().openDialog({ kind: "import-options" }), hint: msg("The unit files are read in, and what a file with several objects becomes.") },
    { id: "file.import-split", ...cmd(msg("Import file as separate parts"), Split, () => void importSeparate(), msg("Make a part of every object and every separate piece in a file.")) },
    { id: "file.3mf-colours", ...soon(msg("3MF colours and materials"), SwatchBook) },
  ]),

  // Settings and Help menus, at the right end of the tab row ------------------------------------
  ...group("settings", msg("Settings"), [
    { id: "file.settings", label: msg("Settings…"), icon: Settings, status: "ready", run: () => ui().openDialog({ kind: "settings" }), otherWords: "options preferences language", hint: msg("Change how tricky3D looks and behaves.") },
    { id: "view.custom-tab", ...soon(msg("Custom menus"), LayoutTemplate) },
    { id: "settings.tessellation-library", ...soon(msg("Tessellation settings library"), Hexagon) },
  ]),
  ...group("settings", msg("Warnings"), [{ id: "view.message-log", ...soon(msg("Show warnings"), MessageSquareWarning) }]),
  ...group("settings", msg("Windows"), [
    { id: "settings.reset-layout", ...soon(msg("Reset window layout"), PanelsTopLeft) },
    { id: "settings.unlock-views", ...soon(msg("Unlock views"), LockOpen) },
    { id: "view.panel-layouts", ...soon(msg("Show views"), PanelRight) },
  ]),
  ...group("settings", "tricky3D", [
    { id: "file.autosave", label: msg("Autosave"), icon: Timer, status: "ready", hint: AUTOSAVE_HINT },
    { id: "settings.platform-size", ...PLATFORM_SIZE },
    { id: "view.language", label: msg("Language"), icon: Languages, status: "ready", submenu: languageRows, hint: msg("Change the language of the menus, panels and messages.") },
  ]),
  ...group("settings", msg("Autosave"), [
    { id: "file.autosave-off", label: msg("Off"), icon: TimerOff, status: "ready", parent: "file.autosave", isActive: (s) => s.autosaveMinutes === 0, run: () => store().setAutosaveMinutes(0), hint: msg("Never save the project automatically.") },
    ...([[2, msg("Every 2 minutes")], [5, msg("Every 5 minutes")], [10, msg("Every 10 minutes")]] as const).map(([m, label]): Entry => ({
      id: `file.autosave-${m}`,
      label,
      icon: Timer,
      status: "ready",
      parent: "file.autosave",
      isActive: (s) => s.autosaveMinutes === m,
      run: () => store().setAutosaveMinutes(m),
      hint: AUTOSAVE_HINT,
    })),
  ]),
  ...group("help", msg("Help"), [
    { id: "help.contents", ...cmd(msg("tricky3D Help"), CircleHelp, () => ui().openHelp("first-steps"), msg("How each tool works, what its settings do and what to watch out for.")) },
    { id: "file.about", label: msg("About tricky3D"), icon: Info, status: "ready", run: () => ui().openDialog({ kind: "about" }), hint: msg("Version, licence and credits.") },
    { id: "help.system", ...soon(msg("System information"), BadgeInfo) },
    { id: "view.find-command", ...cmd(msg("Find a command…"), Search, () => ui().openDialog({ kind: "find-command" }), msg("Type a few letters of a command's name to see where it is, and run it.")), keys: "view.find-command" },
  ]),
  ...group("help", "tricky3D", [
    { id: "file.formats", label: msg("Supported formats…"), icon: FileAxis3d, status: "ready", run: () => ui().openDialog({ kind: "formats" }), hint: msg("File formats tricky3D can read and write.") },
    { id: "view.shortcuts", ...cmd(msg("Keyboard shortcuts"), Keyboard, () => ui().openDialog({ kind: "settings", tab: "shortcuts" }), msg("See every key, and change the ones you want.")) },
  ]),

  // Home: the reference's layout, left to right. The repair tools are in the Repair tab and the repair right-click
  // menu, where the reference has them.
  ...editGroup("home"),
  ...group("home", msg("My machines"), [{ id: "home.my-machines", ...soon(msg("My machines"), Printer), ...BIG }]),
  ...group("home", msg("Add parts"), [
    { id: "home.add-part", ...ADD_PART, ...BIG },
    { id: "home.part-library", ...PART_LIBRARY, ...BIG },
    { id: "home.platform-statistics", ...PLATFORM_STATS, ...BIG },
  ]),
  ...group("home", msg("Prepare"), [
    { id: "home.repair", ...REPAIR, ...BIG },
    { id: "home.run-script", label: msg("Run script"), icon: ScrollText, status: "ready", ...BIG, hint: msg("Run a repair script on the selected part.") },
    { id: "home.run-repair-script", ...RUN_REPAIR_SCRIPT, parent: "home.run-script" },
    { id: "home.run-support-script", ...soon(msg("Run support script"), Construction), parent: "home.run-script" },
    { id: "home.run-lua-script", ...soon(msg("Run Lua script"), FileCode), parent: "home.run-script" },
  ]),
  ...group("home", msg("Analyze"), [
    { id: "home.new-analysis", label: msg("New analysis"), icon: ChartArea, status: "ready", ...BIG, hint: msg("Analyze the selected part. Its results go under it in the parts tree.") },
    { id: "home.analysis-skin", ...SKIN, label: msg("Up-/Down-skin"), parent: "home.new-analysis" },
    { id: "home.analysis-gravity", ...GRAVITY, parent: "home.new-analysis" },
    { id: "home.analysis-standard", ...STANDARD, parent: "home.new-analysis" },
    { id: "home.analysis-shadow", ...SHADOW, parent: "home.new-analysis" },
    { id: "home.analysis-support-volume", ...SUPPORT_VOLUME, parent: "home.new-analysis" },
    { id: "home.analysis-wall-thickness", ...WALL, parent: "home.new-analysis" },
    { id: "home.measure", ...MEASURE, ...BIG },
  ]),
  ...group("home", msg("Modify"), [
    { id: "home.boolean", ...BOOLEAN, ...BIG },
    { id: "home.generate-shell", ...SHELL, ...BIG },
    ...labelMenu("home.generate-label", ["home.label-text", "home.label-image", "home.label-tag", "home.label-list"]),
  ]),
  ...group("home", msg("Arrange"), [
    { id: "home.scale", ...SCALE, ...BIG },
    { id: "home.rotate", ...ROTATE, ...BIG },
    { id: "home.move", ...MOVE, ...BIG },
    { id: "home.orient", ...ORIENT, ...BIG },
    ...duplicateMenu("home.duplicate", ["home.duplicate-count", "home.duplicate-fill", "home.duplicate-grid"]),
    { id: "home.pack", label: msg("Pack"), icon: Blocks, status: "ready", ...BIG, hint: PACK_HINT },
    ...packEntries("home").map((e): Entry => ({ ...e, parent: "home.pack" })),
  ]),
  ...group("home", msg("Support"), [
    { id: "home.generate-supports", ...soon(msg("Generate supports"), Construction), ...BIG },
    { id: "home.supports-manual", ...soon(msg("Open support editor"), PenTool), parent: "home.generate-supports" },
    { id: "home.supports-script", ...soon(msg("Run support script"), Play), parent: "home.generate-supports" },
    { id: "home.manage-supports", ...soon(msg("Manage supports"), Settings2), ...BIG },
    { id: "home.supports-remove", ...soon(msg("Remove attached support"), Trash), parent: "home.manage-supports" },
    { id: "home.supports-export", ...soon(msg("Detach support to new part"), FileOutput), parent: "home.manage-supports" },
  ]),
  ...group("home", msg("Slice parts"), [{ id: "home.slice-parts", ...soon(msg("Slice parts"), Layers), ...BIG }]),
  ...zoomGroup("home"),
  ...group("home", msg("Utilities"), [{ id: "home.open-utility", ...soon(msg("Open Utility"), AppWindow), ...BIG }]),

  // Analyze -----------------------------------------------------------------------------------
  ...editGroup("analyze"),
  ...group("analyze", msg("Platform overview"), [{ id: "analyze.platform-statistics", ...PLATFORM_STATS, label: msg("Platform overview"), ...BIG }]),
  ...group("analyze", msg("Analysis"), [
    { id: "analyze.overhangs", ...SKIN, ...BIG },
    { id: "analyze.centre-of-mass", ...GRAVITY, ...BIG },
    { id: "analyze.standard", ...STANDARD, ...BIG },
    { id: "analyze.footprint", ...SHADOW, ...BIG },
    { id: "analyze.support-volume", ...SUPPORT_VOLUME, ...BIG },
    { id: "analyze.wall-thickness-map", ...WALL, ...BIG },
    { id: "analyze.measure", ...MEASURE, ...BIG },
    { id: "analyze.compare", ...COMPARE, ...BIG },
    { id: "analyze.layer-area", ...LAYERS, ...BIG },
  ]),
  ...collisionGroup("analyze", ["analyze.collisions", "analyze.interlock", "analyze.lift-out"]),
  ...group("analyze", msg("Generate report"), [{ id: "analyze.report", ...cmd(msg("Generate report"), FileText, () => ui().openDialog({ kind: "report" }), msg("Save a list of the parts with a picture, size and volume of each, as a PDF or a web page.")), ...BIG }]),
  ...zoomGroup("analyze"),
  ...group("analyze", MORE, [
    { id: "analyze.information", label: msg("Information"), icon: Info, status: "ready", run: () => ui().focusSection("information"), outsideRepair: true, hint: msg("Show size, volume and mesh counts in the right panel.") },
    { id: "analyze.wall-thickness", label: msg("Wall at a point"), icon: RulerDimensionLine, status: "ready", run: wallAtPoint, hint: msg("Click a point on a part to measure the wall straight through to the other side.") },
    { id: "analyze.drawing", ...soon(msg("Dimensioned drawing"), DraftingCompass) },
  ]),

  // Modify ------------------------------------------------------------------------------------
  ...editGroup("modify"),
  ...group("modify", msg("Split and merge"), [
    { id: "modify.cut-menu", label: msg("Cut"), icon: Scissors, status: "ready", ...BIG, hint: msg("Cut the selected parts.") },
    { id: "modify.cut", ...CUT, parent: "modify.cut-menu" },
    { id: "modify.stencil-cut", label: msg("Free cut"), otherWords: "polygon cut lasso", icon: ScissorsLineDashed, status: "ready", run: openFreeCut, rebuilds: true, parent: "modify.cut-menu", outsideRepair: true, needs: 1, hint: msg("Draw a polygon, a rectangle or a circle in the view and cut the selected parts along it, straight through or to a depth.") },
    { id: "modify.boolean", ...BOOLEAN, ...BIG },
    { id: "modify.edit-shells", label: msg("Edit shells"), icon: Boxes, status: "ready", ...BIG, hint: msg("Split a part into its shells, or merge parts into one.") },
    { id: "modify.split-shells", ...SPLIT_SHELLS, parent: "modify.edit-shells" },
    { id: "modify.extract-shells", ...EXTRACT_SHELLS, parent: "modify.edit-shells" },
    { id: "modify.merge-parts", ...MERGE, parent: "modify.edit-shells" },
  ]),
  ...group("modify", msg("Mirror and scale"), [
    { id: "modify.mirror", ...MIRROR, ...BIG },
    { id: "modify.invert-part", ...INVERT, ...BIG },
    { id: "modify.scale", ...SCALE, ...BIG },
    ...unitsMenu("modify.convert-units"),
  ]),
  ...group("modify", msg("Enhance"), [
    { id: "modify.tessellation", ...soon(msg("Tessellation"), Hexagon), ...BIG },
    { id: "modify.z-compensation", ...Z_COMP, ...BIG },
    { id: "modify.manipulate-mesh", ...MANIPULATE, ...BIG },
    { id: "modify.texture-colour", ...soon(msg("Texture and colour"), Palette), ...BIG },
    ...labelMenu("modify.label", ["modify.label-text", "modify.label-image", "modify.label-tags", "modify.label-list"]),
    { id: "modify.base-plate", ...BASE_PLATE, ...BIG },
    { id: "modify.remove-add-ons", ...soon(msg("Remove parametric add-ons"), PackageMinus), ...BIG },
  ]),
  ...group("modify", msg("Hollowing"), [
    { id: "modify.hollow", ...SHELL, ...BIG },
    { id: "modify.perforation", ...PERFORATION, ...BIG },
  ]),
  ...group("modify", msg("Lattices"), [
    { id: "modify.lattice-assistant", ...soon(msg("Lattice assistant"), WandSparkles), ...BIG },
    { id: "modify.lattice-commander", ...soon(msg("Lattice commander"), Network), ...BIG },
    { id: "modify.structure-library", ...soon(msg("Structure library"), Library), ...BIG },
  ]),
  ...zoomGroup("modify"),
  ...group("modify", MORE, [
    { id: "modify.hollow-tool", ...HOLLOW },
    { id: "modify.shear", ...SHEAR },
    { id: "modify.export", ...EXPORT },
    { id: "modify.invert-negative", ...INVERT_NEGATIVE },
    { id: "modify.qr-code", ...soon(msg("QR code label"), QrCode) },
  ]),

  // Arrange -----------------------------------------------------------------------------------
  ...editGroup("arrange"),
  ...group("arrange", msg("Scale"), [
    { id: "arrange.scale", ...SCALE, ...BIG },
    ...unitsMenu("arrange.convert-units"),
  ]),
  ...group("arrange", msg("Orient"), [
    { id: "arrange.rotate", ...ROTATE, ...BIG },
    { id: "arrange.orient", ...ORIENT, ...BIG },
    { id: "arrange.min-box", ...MIN_BOX, ...BIG },
    { id: "arrange.align", label: msg("Align"), icon: AlignStartVertical, status: "ready", ...BIG, hint: msg("Line the selected parts up with each other, put them on the platform, or lay one flat.") },
    { id: "arrange.align-parts", label: msg("Align parts to each other"), icon: AlignStartHorizontal, status: "ready", parent: "arrange.align", group: msg("Align"), hint: msg("Line the selected parts up by the box round all of them.") },
    ...ALIGN_TO_EACH_OTHER.map(([how, label, icon, hint]): Entry => ({ id: `arrange.align-${how}`, label, icon, status: "ready", run: align(how), parent: "arrange.align-parts", needs: 2, outsideRepair: true, hint })),
    { id: "arrange.align-platform", label: msg("Align to the platform"), icon: ArrowDownToLine, status: "ready", parent: "arrange.align", group: msg("Align"), hint: msg("Centre the selection on the platform, move it to the origin, or drop each part onto it.") },
    ...ALIGN_TO_PLATFORM.map(([how, label, icon, hint]): Entry => ({ id: `arrange.align-${how}`, label, icon, status: "ready", run: align(how), parent: "arrange.align-platform", needs: 1, outsideRepair: true, hint })),
    { id: "arrange.front-left", label: msg("Move to front-left corner"), icon: ArrowDownLeft, status: "ready", run: moveFrontLeft, parent: "arrange.align-platform", needs: 1, outsideRepair: true, hint: msg("Move the selection, as one thing, to the platform's front-left corner. Heights stay.") },
    { id: "arrange.align-to-part", label: msg("Match a reference part"), icon: CopyCheck, status: "ready", parent: "arrange.align", group: msg("Align"), hint: msg("Turn or move parts so a face of theirs matches a face of another part: click both.") },
    { id: "arrange.match-parallel", label: msg("Faces parallel"), icon: Link2, status: "ready", run: () => startMatch("parallel"), viewTool: "match-parallel", parent: "arrange.align-to-part", outsideRepair: true, hint: msg("Click a face of the part to move, then a face of another part: they turn the same way.") },
    { id: "arrange.match-opposite", label: msg("Faces opposite"), icon: ArrowLeftRight, status: "ready", run: () => startMatch("opposite"), viewTool: "match-opposite", parent: "arrange.align-to-part", outsideRepair: true, hint: msg("Click a face of the part to move, then a face of another part: they turn to each other.") },
    { id: "arrange.match-stack", label: msg("Stacked"), icon: Layers2, status: "ready", run: () => startMatch("stack"), viewTool: "match-stack", parent: "arrange.align-to-part", outsideRepair: true, hint: msg("Click a face of the part to move, then a face of another part: the first lies on the second.") },
    { id: "arrange.face-down", label: msg("Lay a face on the platform"), icon: SquareArrowDown, status: "ready", run: startLayFlat, viewTool: "lay-flat", parent: "arrange.align", group: msg("Lay flat"), outsideRepair: true, hint: msg("Click a face of a part: the part turns so that face lies on the platform.") },
    { id: "arrange.lay-flat-auto", label: msg("Lay flat automatically"), icon: ArrowDownToDot, status: "ready", run: () => void layFlatAuto(), parent: "arrange.align", group: msg("Lay flat"), outsideRepair: true, hint: msg("Turn each selected part onto its largest flat face."), needs: 1 },
    { id: "arrange.platform-to-part", ...ALIGN_PLATFORM_TO_PART, ...BIG },
  ]),
  ...group("arrange", msg("Arrange"), [
    { id: "arrange.move", ...MOVE, ...BIG },
    { id: "arrange.place-on-platform", ...PUT_ON_PLATFORM, ...BIG },
    ...duplicateMenu("arrange.copies", ["arrange.copy-count", "arrange.fill-platform", "arrange.copies-grid"]),
    { id: "arrange.mirror", ...MIRROR, ...BIG },
  ]),
  ...group("arrange", msg("Packing"), [
    ...packEntries("arrange").map((e): Entry => ({ ...e, ...BIG })),
    { id: "arrange.auto-arrange", ...AUTO_ARRANGE, ...BIG },
  ]),
  ...group("arrange", msg("Fixture"), [
    { id: "arrange.cage", ...soon(msg("Generate cage"), Package), ...BIG },
    { id: "arrange.base-plate", ...BASE_PLATE, ...BIG },
  ]),
  ...collisionGroup("arrange", ["arrange.collisions", "arrange.interlock", "arrange.lift-out"]),
  ...zoomGroup("arrange"),
  ...group("arrange", MORE, [
    { id: "arrange.centre-on-platform", label: msg("Centre on platform"), icon: Target, status: "ready", run: centreOnPlatform, outsideRepair: true, hint: msg("Move the selection to the middle of the platform."), needs: 1 },
    { id: "arrange.platform-size", ...PLATFORM_SIZE },
    { id: "arrange.packing-settings", ...PACKING_SETTINGS },
    { id: "arrange.rename-template", ...RENAME_PATTERN },
    { id: "arrange.platforms", ...PLATFORMS },
    { id: "arrange.no-build-zones", ...ADD_ZONE },
  ]),

  // View menu ---------------------------------------------------------------------------------
  ...group("view", msg("Camera"), [
    { id: "view.perspectives", label: msg("Perspective"), icon: Box, status: "ready", hint: msg("Look at the platform from one side.") },
    { id: "view.front", label: msg("Front"), icon: Square, status: "ready", run: viewFrom("front"), parent: "view.perspectives", hint: msg("Look from the front.") },
    { id: "view.back", label: msg("Back"), icon: SquareDashed, status: "ready", run: viewFrom("back"), parent: "view.perspectives", hint: msg("Look from the back.") },
    { id: "view.left", label: msg("Left"), icon: PanelLeft, status: "ready", run: viewFrom("left"), parent: "view.perspectives", hint: msg("Look from the left.") },
    { id: "view.right", label: msg("Right"), icon: PanelRight, status: "ready", run: viewFrom("right"), parent: "view.perspectives", hint: msg("Look from the right.") },
    { id: "view.top", label: msg("Top"), icon: PanelTop, status: "ready", run: viewFrom("top"), parent: "view.perspectives", hint: msg("Look straight down.") },
    { id: "view.bottom", label: msg("Bottom"), icon: PanelBottom, status: "ready", run: viewFrom("bottom"), parent: "view.perspectives", hint: msg("Look straight up from below.") },
    { id: "view.iso", label: msg("Isometric"), icon: Box, status: "ready", run: viewFrom("iso"), keys: "view.iso", parent: "view.perspectives", hint: msg("Look at the platform from a front corner.") },
    { id: "view.zoom", label: msg("Zoom to"), icon: ScanSearch, status: "ready", hint: msg("Fit something in the view.") },
    { id: "view.zoom-everything", ...ZOOM_EVERYTHING, parent: "view.zoom" },
    { id: "view.zoom-platform", ...ZOOM_PLATFORM, parent: "view.zoom" },
    { id: "view.zoom-parts", ...ZOOM_PARTS, parent: "view.zoom" },
    { id: "view.zoom-selected", ...ZOOM_SELECTED, parent: "view.zoom" },
    { id: "view.zoom-area", ...ZOOM_AREA, parent: "view.zoom" },
    { id: "view.zoom-point", ...ZOOM_POINT, label: msg("Centre view on point") },
  ]),
  ...group("view", msg("Show"), [
    { id: "view.level-of-detail", label: msg("Level of detail"), icon: Shapes, status: "ready", hint: msg("Draw the selected parts with fewer triangles, so big ones turn smoothly. Only the picture changes, never the part.") },
    ...LODS.map(({ lod, label }): Entry => ({
      id: `view.lod-${lod}`,
      label,
      icon: Shapes,
      status: "ready",
      run: () => setLevelOfDetail(lod),
      parent: "view.level-of-detail",
      isActive: (s) => s.selection.length > 0 && s.parts.every((p) => (p.lod ?? 100) === lod || !s.selection.includes(p.id)),
      needs: 1,
      hint: lod === "auto" ? msg("Draw big parts lighter while the view moves, and in full once it stops.") : lod === 100 ? msg("Draw all triangles.") : lodHint(lod),
      hintNow: typeof lod === "number" && lod < 100 ? () => lodHint(lod) : undefined,
    })),
    { id: "view.highlight-backfaces", ...soon(msg("Highlight backfaces"), FlipHorizontal2), keys: "view.highlight-backfaces" },
    { id: "view.highlight-edges", ...soon(msg("Highlight edges"), Cuboid), keys: "view.highlight-edges" },
    { id: "view.show-platform", label: msg("Show platform"), icon: Grid2x2, status: "ready", run: flipPlatform, keys: "view.show-platform", isActive: (s) => s.view.showPlatform, hint: msg("Show or hide the build platform and grid.") },
    { id: "view.show-machine", ...soon(msg("Show machine platform"), Printer) },
    { id: "view.always-show-gizmo", label: msg("Show gizmo"), icon: Move3d, status: "ready", run: flipGizmo, keys: "view.always-show-gizmo", isActive: (s) => s.view.alwaysShowGizmo, hint: msg("Show the move and rotate gizmo whenever parts are selected. When off, it shows after Move, Rotate, a scale or its own key.") },
    { id: "view.show-names", ...soon(msg("Show part names"), Type), keys: "view.show-names" },
    { id: "view.highlight-triangles", ...HIGHLIGHT_TRIANGLES },
    { id: "view.show-textures", ...SHOW_TEXTURE },
    { id: "view.show-shadow", ...soon(msg("Show part bounding box shadow"), SunDim) },
    { id: "view.show-no-build", ...cmd(msg("Toggle no-build zone visibility"), Ban, flipZones, msg("Show or hide the no-build zones. While they are hidden, packing and collision checks take no notice of them."), { keys: "view.show-no-build", isActive: (s) => s.view.showZones }) },
  ]),
  ...group("view", msg("All parts"), [
    { id: "view.show-all", ...SHOW_ALL },
    { id: "view.hide-all", ...HIDE_ALL },
    { id: "view.invert-visibility", ...INVERT_VISIBILITY },
  ]),
  ...group("view", msg("Selected parts"), [
    { id: "view.show-selected", ...SHOW_SELECTED },
    { id: "view.hide-selected", ...HIDE_SELECTED },
    { id: "view.selected-transparent", ...TRANSPARENT },
    { id: "view.hide-unselected", ...HIDE_UNSELECTED },
  ]),
  ...group("view", "tricky3D", [
    { id: "view.projection", label: msg("Projection"), icon: Pyramid, status: "ready", hint: msg("Perspective or parallel lines.") },
    { id: "view.perspective", label: msg("Perspective"), icon: Pyramid, status: "ready", run: setView({ projection: "perspective" }), isActive: (s) => s.view.projection === "perspective", parent: "view.projection", hint: msg("Far things look smaller.") },
    { id: "view.orthographic", label: msg("Orthographic"), icon: SquareSquare, status: "ready", run: setView({ projection: "orthographic" }), isActive: (s) => s.view.projection === "orthographic", parent: "view.projection", hint: msg("Parallel lines stay parallel, good for checking sizes.") },
    { id: "view.shading", label: msg("Shading"), icon: Contrast, status: "ready", hint: msg("How parts are drawn.") },
    { id: "view.shaded", label: msg("Shaded"), icon: Contrast, status: "ready", run: setView({ shading: "shaded" }), isActive: (s) => s.view.shading === "shaded", parent: "view.shading", hint: msg("Draw solid surfaces.") },
    { id: "view.wireframe", label: msg("Wireframe"), icon: Globe, status: "ready", run: setView({ shading: "wireframe" }), isActive: (s) => s.view.shading === "wireframe", parent: "view.shading", hint: msg("Draw triangle edges only.") },
    { id: "view.shaded-edges", label: msg("Shaded + edges"), icon: Gem, status: "ready", run: setView({ shading: "shaded-edges" }), isActive: (s) => s.view.shading === "shaded-edges", parent: "view.shading", hint: msg("Draw solid surfaces with triangle edges on top.") },
    { id: "view.show-axes", label: msg("Show axes"), icon: Axis3d, status: "ready", run: flipAxes, isActive: (s) => s.view.showAxes, hint: msg("Show or hide the X, Y and Z axes.") },
    { id: "view.show-rulers", label: msg("Show rulers"), icon: Ruler, status: "ready", run: flipRulers, isActive: (s) => s.view.showRulers, hint: msg("Show or hide the millimetre rulers along the left and bottom edges of the view.") },
    { id: "view.display-colours", ...soon(msg("Viewport colours"), PaintBucket) },
  ]),

  // Commands that only the right-click menus list (src/menus/contextMenus.ts puts them in order) -------------
  ...group("context", msg("Part"), [
    { id: "context.copy", ...COPY },
    { id: "context.paste", ...PASTE },
    { id: "context.duplicate", label: msg("Beside the originals"), icon: Copy, status: "ready", run: duplicateSelection, outsideRepair: true, hint: msg("Copy the selected parts beside the originals."), needs: 1 },
    { id: "context.rename", ...RENAME },
    { id: "context.rename-pattern", ...RENAME_PATTERN },
    { id: "context.rename-group", label: msg("Rename group"), icon: Pencil, status: "ready", run: () => ui().openDialog({ kind: "group", rename: groupOfSelection(store()) ?? "" }), outsideRepair: true, needs: 1, unavailable: (s) => (groupOfSelection(s) === null ? NOT_IN_A_GROUP : null), hint: msg("Give the group of the selected parts another name.") },
    { id: "context.ungroup", label: msg("Take out of group"), icon: Ungroup, status: "ready", run: ungroupSelected, outsideRepair: true, needs: 1, unavailable: (s) => (s.parts.some((p) => p.group && s.selection.includes(p.id)) ? null : NOT_IN_A_GROUP), hint: msg("List the selected parts on their own again.") },
    { id: "context.packing-settings", ...PACKING_SETTINGS },
    { id: "context.repair", ...REPAIR },
    { id: "context.batch-repair", label: msg("Repair many parts at once"), icon: ListChecks, status: "ready", run: () => void batchRepair(), outsideRepair: true, hint: msg("Run Default repair on the selected parts, or on every unlocked part.") },
    { id: "context.delete", ...REMOVE },
    { id: "context.centre-view", label: msg("Centre view here"), icon: Crosshair, status: "ready", run: centreViewHere, hint: msg("Orbit around this point from now on.") },
    { id: "context.hide-selected", ...HIDE_SELECTED },
    { id: "context.toggle-transparent", ...TRANSPARENT },
    { id: "context.hide-unselected", ...HIDE_UNSELECTED },
  ]),

  // A loose piece's row in the parts tree (src/loose): each acts on the row that was right-clicked.
  ...group("context", msg("Loose piece"), [
    { id: "loose.show", label: msg("Show piece"), icon: Eye, status: "ready", run: onLooseRow(toggleLoose), onRow: true, hint: msg("Zoom to this piece, colour it and fade the rest; again to go back.") },
    { id: "loose.repair", label: msg("Repair part"), icon: Wrench, status: "ready", run: onLooseRow(repairLoose), onRow: true, outsideRepair: true, hint: msg("Open repair mode on the part with this piece on show.") },
    { id: "loose.remove", label: msg("Remove piece"), icon: Trash, status: "ready", run: onLooseRow(removeLoose), onRow: true, outsideRepair: true, hint: msg("Take this piece out of the part.") },
    { id: "loose.dismiss", label: msg("Dismiss"), icon: X, status: "ready", run: onLooseRow(dismissLoose), onRow: true, hint: msg("Take this row off the part. The piece stays.") },
  ]),

  // Quick-action strip at the bottom of the right panel ---------------------------------------
  ...group("quick", msg("Quick"), [
    { id: "quick.repair", label: msg("Repair"), icon: Wrench, status: "ready", run: repairPart, outsideRepair: true, hint: REPAIR_HINT, needs: 1 },
    { id: "quick.model-package", label: msg("Create model package"), icon: Package, status: "soon" },
    { id: "quick.slice", label: msg("Slice selected parts"), icon: Layers, status: "soon" },
    { id: "quick.file-preview", label: msg("File preview browser"), icon: FileSearch, status: "soon" },
    { id: "quick.collisions", label: msg("Collision detection"), icon: OctagonAlert, status: "ready", run: openCollisions, outsideRepair: true, hint: COLLISIONS_HINT },
  ]),

  // Repair (contextual tab, shown in repair mode) ---------------------------------------------
  ...editGroup("repair", false),
  ...group("repair", msg("Repair"), [
    { id: "repair.script", label: msg("Repair script"), icon: ScrollText, status: "ready", run: pickScript, size: "large", hint: msg("Pick a repair script and run it on the part.") },
    { id: "repair.edit-scripts", label: msg("Edit repair scripts"), icon: FilePen, status: "ready", run: () => void editRepairScripts(), hint: msg("Open the repair scripts list."), needs: 1 },
    { id: "repair.clean-seams", ...CLEAN_SEAMS },
  ]),
  ...group("repair", msg("Info"), [
    { id: "repair.selection-info", label: msg("Show selection info"), icon: BadgeInfo, status: "ready", run: showSelectionInfo, size: "large", hint: msg("Show how many triangles are selected, their area and the shells they touch.") },
    { id: "repair.status", label: msg("Status"), icon: Activity, status: "ready", hint: msg("What is wrong with the part, and its shells.") },
    { id: "repair.damage-warnings", label: msg("Damage warnings"), icon: TriangleAlert, status: "ready", run: () => void damageWarnings(), parent: "repair.status", hint: msg("Show what is wrong with the part."), needs: 1 },
    { id: "repair.problem-counts", label: msg("Problem counts"), icon: ClipboardList, status: "ready", run: () => void problemCounts(), parent: "repair.status", hint: msg("Count the holes, borders and other problems."), needs: 1 },
    { id: "repair.shell-list", label: msg("Shell list"), icon: List, status: "ready", run: () => void shellList(), parent: "repair.status", hint: msg("Open the shell list for the part being repaired."), needs: 1 },
  ]),
  ...group("repair", msg("Select"), [
    { id: "repair.select-primitive", label: msg("Primitive"), icon: Shapes, status: "ready", ...BIG, run: pickTool("area"), repairActive: toolIs("area"), hint: msg("Drag a rectangle anywhere to select the triangles facing you.") },
    { id: "repair.select-triangle", label: msg("Triangle"), icon: Triangle, status: "ready", ...BIG, keys: "repair.select-triangle", run: pickTool("triangle"), repairActive: toolIs("triangle"), hint: msg("Click to select single triangles.") },
    { id: "repair.select-surface", label: msg("Surface"), icon: VectorSquare, status: "ready", ...BIG, keys: "repair.select-surface", run: pickTool("surface"), repairActive: toolIs("surface"), hint: msg("Click to select a surface: the triangles around it up to the View tab's tolerance angle.") },
    { id: "repair.select-brush", label: msg("Brush"), icon: Brush, status: "ready", ...BIG, run: pickTool("brush"), repairActive: toolIs("brush"), hint: msg("Drag across the part to select the triangles under the pointer.") },
    { id: "repair.select-shell", label: msg("Shell"), icon: Cuboid, status: "ready", ...BIG, keys: "repair.select-shell", run: pickTool("shell"), repairActive: toolIs("shell"), hint: msg("Click to select a whole shell.") },
    { id: "repair.select-all", label: msg("All"), icon: SquareCheckBig, status: "ready", ...BIG, run: selectAll, hint: msg("Select every triangle.") },
    { id: "repair.select-none", label: msg("None"), icon: SquareX, status: "ready", ...BIG, run: selectNone, keys: "repair.select-none", hint: msg("Clear the triangle selection.") },
    { id: "repair.select-overlap", label: msg("Overlap"), icon: Layers2, status: "ready", run: () => void findOverlaps(), hint: msg("Select the triangles that cross or repeat others, over the whole part.") },
    { id: "repair.select-toggle", label: msg("Toggle"), icon: ToggleLeft, status: "ready", run: invertSelection, hint: msg("Select the unselected triangles and deselect the selected ones.") },
    { id: "repair.select-advanced", label: msg("Advanced"), icon: SlidersHorizontal, status: "ready" },
    { id: "repair.select-criteria", label: msg("Select damaged triangles"), icon: ListFilter, status: "ready", run: () => void selectByCriteria(), parent: "repair.select-advanced", hint: msg("Select every damaged triangle.") },
    { id: "repair.hide-triangles", label: msg("Hide selected triangles"), icon: EyeOff, status: "ready", run: () => void hideTriangles(), parent: "repair.select-advanced", hint: msg("Hide the selected triangles, or show them all again.") },
  ]),
  ...group("repair", msg("Refine mesh"), [
    { id: "repair.refine-mesh", label: msg("Refine mesh"), icon: Grid3x3, status: "ready", ...BIG, hint: msg("Use fewer, more or smoother triangles.") },
    { id: "repair.reduce", ...REDUCE, parent: "repair.refine-mesh" },
    { id: "repair.refine", ...REFINE, parent: "repair.refine-mesh" },
    { id: "repair.smooth", ...SMOOTH, parent: "repair.refine-mesh" },
    { id: "repair.z-comp", ...Z_COMP },
    { id: "repair.remesh", ...REMESH },
    { id: "repair.offset", ...OFFSET },
    { id: "repair.join-contours", label: msg("Join contours"), icon: Waypoints, status: "soon" },
    { id: "repair.close-freeform", label: msg("Close freeform holes"), icon: CircleDashed, status: "soon" },
    { id: "repair.split-non-manifold", label: msg("Split non-manifold edges"), icon: Unlink2, status: "ready", run: repairAction("split_non_manifold_edges"), hint: msg("Separate edges shared by more than two triangles.") },
  ]),
  ...group("repair", msg("Add"), [
    { id: "repair.add-triangle", label: msg("Add triangle"), icon: TriangleRight, status: "soon" },
    { id: "repair.add-nodes", label: msg("Add nodes"), icon: CirclePlus, status: "soon" },
    { id: "repair.add-free-triangle", label: msg("Add free triangle"), icon: TriangleDashed, status: "soon" },
  ]),
  ...group("repair", msg("Remove"), [
    { id: "repair.remove-triangles", label: msg("Remove triangle"), icon: Trash, status: "ready", run: removeTriangles, keys: "repair.remove-triangles", needsTriangles: true, hint: msg("Delete the selected triangles.") },
    { id: "repair.remove-edge", label: msg("Remove edge"), icon: Eraser, status: "soon" },
  ]),
  ...group("repair", msg("Edit mesh"), [
    { id: "repair.flip-selected", label: msg("Flip selected"), icon: RefreshCcw, status: "ready", run: flipTriangles, needsTriangles: true, hint: msg("Turn the selected triangles to face the other way.") },
    { id: "repair.move-nodes", label: msg("Move nodes"), icon: Move, status: "ready", run: () => void moveNodes(), repairActive: editIs("move-nodes"), hint: msg("Drag a point of the surface; the triangles round it follow."), needs: 1 },
    { id: "repair.cut-surfaces", label: msg("Cut surfaces"), icon: PenLine, status: "ready", run: () => void cutSurfaces(), repairActive: editIs("cut"), hint: msg("Draw a line on the surface through clicked points and cut the surface open along it."), needs: 1 },
    { id: "repair.extrude", ...EXTRUDE, label: msg("Extrude surfaces") },
    { id: "repair.extract", label: msg("Extract parts"), icon: SquareArrowOutUpRight, status: "ready", hint: msg("Make a new part from the selected triangles.") },
    { id: "repair.extract-copy", label: msg("Extract selected triangles as part"), icon: SquareArrowOutUpRight, status: "ready", run: extractCopy, parent: "repair.extract", needsTriangles: true, hint: msg("Add the selected triangles as a new part and keep them here too.") },
    { id: "repair.extract-separate", label: msg("Separate selection as part"), icon: PackageOpen, status: "ready", run: extractSeparate, parent: "repair.extract", needsTriangles: true, hint: msg("Move the selected triangles out into a new part.") },
    { id: "repair.extract-shells", label: msg("Selected shells to new part"), icon: PackageOpen, status: "ready", run: () => void extractSelectedShells(), parent: "repair.extract", hint: msg("Copy the shells the selected triangles belong to into a new part."), needs: 1 },
  ]),
  ...group("repair", msg("Zoom to"), [
    { id: "repair.zoom-part", label: msg("Part"), icon: ScanSearch, status: "ready", run: zoomToPart, hint: msg("Fit the part in the view.") },
    { id: "repair.zoom-selected", label: msg("Selected"), icon: Focus, status: "ready", run: zoomToTriangles, keys: "repair.zoom-selected", hint: msg("Fit the selected triangles in the view, or the part when none is selected.") },
    { id: "repair.zoom-area", label: msg("Area"), icon: ScanLine, status: "ready", run: viewTool("zoom-area"), viewTool: "zoom-area", hint: msg("Drag a rectangle in the view to zoom into it.") },
  ]),
  ...group("repair", msg("Close"), [
    { id: "repair.apply", label: msg("Apply repair"), icon: CheckCheck, status: "ready", run: requestApply, size: "large", hint: msg("Keep the repaired part and leave repair mode.") },
    { id: "repair.close", label: msg("Close repair"), icon: X, status: "ready", run: () => void closeRepair(), size: "large", hint: msg("Leave repair mode without applying the changes.") },
  ]),

  // Boolean operations (contextual tab, shown while the mode is open) -------------------------
  ...editGroup("boolean", false),
  ...group("boolean", msg("Select"), [
    { id: "boolean.select", label: msg("Select"), icon: MousePointer2, status: "ready", run: pickBooleanTool("select"), booleanActive: booleanToolIs("select"), size: "large", hint: msg("Click a part to select it in its list.") },
  ]),
  ...group("boolean", msg("Zoom to"), [
    { id: "boolean.zoom-area", label: msg("Zoom to area"), icon: ScanLine, status: "ready", run: pickBooleanTool("zoom-area"), booleanActive: booleanToolIs("zoom-area"), size: "large", hint: msg("Drag a rectangle in the view to zoom into it.") },
    { id: "boolean.zoom-part", label: msg("Zoom to part"), icon: ScanSearch, status: "ready", run: zoomToBooleanPart, size: "large", hint: msg("Fit the part selected in the lists in the view, or all of their parts when none is selected.") },
  ]),
  ...group("boolean", msg("Exit Boolean operations"), [
    { id: "boolean.ok", label: "OK", icon: CheckCheck, status: "ready", run: acceptBoolean, size: "large", hint: msg("Add the result as a new part and leave Boolean operations.") },
    { id: "boolean.close", label: msg("Close Boolean operations"), icon: X, status: "ready", run: () => void closeBooleanMode(), size: "large", hint: msg("Leave Boolean operations without adding a result.") },
  ]),

  // Measurement (contextual tab, shown in Measure mode) ---------------------------------------
  ...editGroup("measure", false),
  ...group("measure", msg("New measurement"), [
    ...MENU_GROUPS.flatMap((g): Entry[] => [
      { id: `measure.${g}`, label: GROUP_LABELS[g], icon: GROUP_ICONS[g], status: "ready", size: "large", measureActive: groupIs(g), hint: `Measurements that start from a ${GROUP_LABELS[g].toLowerCase()}.`, hintNow: () => t("Measurements that start from a {label}.", { label: mid(t(GROUP_LABELS[g])) }) },
      ...toolEntries(g, `measure.${g}`),
    ]),
    ...toolEntries("wall"),
    ...toolEntries("angle3"),
  ]),
  ...group("measure", msg("Exit measurement"), [
    { id: "measure.cancel", label: msg("Cancel"), icon: X, status: "ready", run: closeMeasure, size: "large", hint: msg("Leave Measure. The measurements stay with their parts and show again next time.") },
  ]),

  // Part analysis (contextual tab, shown while an analysis is on show) ------------------------
  ...editGroup("analysis", false),
  ...group("analysis", msg("Zoom to"), [
    { id: "analysis.zoom-part", label: msg("Zoom to part"), icon: ScanSearch, status: "ready", run: zoomToAnalysisPart, size: "large", hint: msg("Fit the analysed part in the view.") },
    { id: "analysis.zoom-area", label: msg("Zoom to area"), icon: ScanLine, status: "ready", run: viewTool("zoom-area"), viewTool: "zoom-area", size: "large", hint: msg("Drag a rectangle in the view to zoom into it.") },
  ]),
  ...group("analysis", msg("Analyze"), [
    { id: "analysis.measure", ...MEASURE, ...BIG },
  ]),
  ...group("analysis", msg("Exit part analysis"), [
    { id: "analysis.ok", label: "OK", icon: Check, status: "ready", run: closeAnalysisView, size: "large", hint: msg("Leave the analysis. It stays in the parts tree under its part.") },
    { id: "analysis.close", label: msg("Close part analysis"), icon: X, status: "ready", run: closeShownAnalysis, size: "large", hint: msg("Leave the analysis and take it off the part (one undo step).") },
  ]),

  // Label generation (contextual tab, shown while the mode is open) ---------------------------
  ...group("label", msg("Edit"), [
    { id: "label.save", label: msg("Save"), keys: "file.save", icon: Save, status: "ready", run: saveProject, hint: msg("Save the whole project as a tricky3D project file (.3mf). For an STL or another mesh file, use Export. Labels not yet applied are not saved.") },
    { id: "label.undo", label: msg("Undo"), keys: "modify.undo", icon: Undo2, status: "ready", run: undo, dropdown: () => historyMenu("undo"), hint: msg("Undo the last change to the labels. The arrow lists the recent changes.") },
    { id: "label.redo", label: msg("Redo"), keys: "modify.redo", icon: Redo2, status: "ready", run: redo, dropdown: () => historyMenu("redo"), hint: msg("Redo the change you undid.") },
  ]),
  ...group("label", msg("Generate label"), [
    { id: "label.select", label: msg("Select"), icon: MousePointer2, status: "ready", run: () => pickLabelTool("select"), labelActive: (l) => l.session?.tool === "select", size: "large", hint: msg("Click a label to change it; drag its handles to move, size and turn it.") },
    { id: "label.place", label: msg("Place label"), icon: MapPin, status: "ready", run: () => placeKind(), labelActive: (l) => l.session?.tool === "place", size: "large", hint: msg("Click on the part to place another label of the kind picked last.") },
    { id: "label.generate", label: msg("Generate label"), icon: Tag, status: "ready", size: "large" },
    { id: "label.add-text", label: msg("Text"), icon: Type, status: "ready", run: () => placeKind("text"), parent: "label.generate", labelActive: kindIs("text"), hint: LABEL_HINTS.text },
    { id: "label.add-image", label: msg("Image"), icon: Stamp, status: "ready", run: () => placeKind("image"), parent: "label.generate", labelActive: kindIs("image"), hint: LABEL_HINTS.image },
    { id: "label.add-tag", label: msg("Tag"), icon: Tags, status: "ready", run: () => placeKind("tag"), parent: "label.generate", labelActive: kindIs("tag"), hint: LABEL_HINTS.tag },
    { id: "label.add-list", label: msg("Text from list"), icon: ListOrdered, status: "ready", run: () => placeKind("list"), parent: "label.generate", labelActive: kindIs("list"), hint: LABEL_HINTS.list },
    { id: "label.lua", ...soon(msg("Generate Lua snippet"), FileCode), ...BIG },
  ]),
  ...group("label", msg("Zoom to"), [
    { id: "label.zoom-part", label: msg("Zoom to part"), icon: ScanSearch, status: "ready", run: zoomToLabelPart, size: "large", hint: msg("Fit the part being labelled in the view.") },
    { id: "label.zoom-label", label: msg("Zoom to label"), icon: Focus, status: "ready", run: zoomToLabel, size: "large", hint: msg("Fit the selected label in the view, or all of them when none is selected.") },
    { id: "label.zoom-area", label: msg("Zoom to area"), icon: ScanLine, status: "ready", run: viewTool("zoom-area"), viewTool: "zoom-area", size: "large", hint: msg("Drag a rectangle in the view to zoom into it.") },
  ]),
  ...group("label", msg("Exit label generation"), [
    { id: "label.apply", label: msg("Apply to part"), icon: Check, status: "ready", run: () => void applyLabelMode(), size: "large", hint: msg("Put the labels into the part, then choose whether to keep the original.") },
    { id: "label.close", label: msg("Close label generation"), icon: X, status: "ready", run: () => void closeLabelMode(), size: "large", hint: msg("Leave without applying the labels.") },
  ]),

  // Mesh manipulation (contextual tab, shown while the Manipulate mesh panel is open on a part) --
  ...editGroup("manipulate", false),
  ...group("manipulate", msg("Manipulation"), [
    { id: "manipulate.shear", ...SHEAR, run: () => { closeManipulate(); openShear(); }, outsideRepair: undefined, ...BIG },
    { id: "modify.extrude", ...EXTRUDE, ...BIG },
    { id: "modify.distort", ...soon(msg("Distort vertices"), HandGrab), ...BIG },
  ]),
  ...group("manipulate", msg("Zoom to"), [
    { id: "manipulate.zoom-part", ...ZOOM_SELECTED, label: msg("Zoom to part"), ...BIG },
    { id: "manipulate.zoom-area", ...ZOOM_AREA, label: msg("Zoom to area"), ...BIG },
  ]),
  ...group("manipulate", msg("Exit mesh manipulation"), [
    { id: "manipulate.apply", ...cmd(msg("Apply to part"), Check, () => void applyManipulate(), msg("Put the result into the part and leave Manipulate mesh.")), ...BIG },
    { id: "manipulate.close", ...cmd(msg("Exit mesh manipulation"), X, closeManipulate, msg("Leave without changing the part.")), ...BIG },
  ]),
  ...group("manipulate", MORE, [
    { id: "modify.reduce-triangles", ...REDUCE },
    { id: "modify.smooth", ...cmd(msg("Smooth"), WavesHorizontal, () => openManipulate("smooth"), msg("Flatten rough surfaces without shrinking the part; sharp edges can stay sharp.")) },
    { id: "modify.refine", ...cmd(msg("Refine"), Grid3x3, () => openManipulate("refine"), msg("Split triangles until no edge is longer than a length you set.")) },
    { id: "modify.remesh", ...REMESH },
    { id: "modify.offset-surface", ...OFFSET, label: msg("Offset selected surface") },
    { id: "modify.offset-holes", ...OFFSET_HOLES },
    { id: "modify.surface-pattern", ...soon(msg("Generate surface structure"), Grid2x2) },
  ]),

  // Part library (contextual tab, shown while the library is open) -----------------------------
  ...group("library", msg("Create"), [
    { id: "library.create", label: msg("Create part"), icon: PackagePlus, status: "ready", run: () => void createPart(), size: "large", hint: msg("Add the part on the middle of the platform (or, made from the selection, where it is), and close the library.") },
  ]),
  ...group("library", msg("Close"), [
    { id: "library.cancel", label: msg("Cancel"), icon: X, status: "ready", run: closePartLibrary, size: "large", hint: msg("Close the part library without adding a part.") },
  ]),

  // Repair context menu (right-click on the working copy), top to bottom: the reference's entries, then ours ---
  ...group("repair-context", msg("Selection"), [
    { id: "repair-ctx.add-triangle", label: msg("Add this triangle to selection"), icon: Triangle, status: "ready", run: addUnderCursor("triangle"), underCursor: true, hint: msg("Add the triangle under the cursor to the selection.") },
    { id: "repair-ctx.add-surface", label: msg("Add this surface to selection"), icon: VectorSquare, status: "ready", run: addUnderCursor("surface"), underCursor: true, hint: msg("Add the surface under the cursor to the selection, up to the View tab's tolerance angle.") },
    { id: "repair-ctx.add-shell", label: msg("Add this shell to selection"), icon: Cuboid, status: "ready", run: addUnderCursor("shell"), underCursor: true, hint: msg("Add the shell under the cursor to the selection.") },
    { id: "repair-ctx.drop-triangle", label: msg("Remove this triangle from selection"), icon: Triangle, status: "ready", run: dropUnderCursor("triangle"), underCursor: true, needsTriangles: true, hint: msg("Take the triangle under the cursor out of the selection.") },
    { id: "repair-ctx.drop-surface", label: msg("Remove this surface from selection"), icon: VectorSquare, status: "ready", run: dropUnderCursor("surface"), underCursor: true, needsTriangles: true, hint: msg("Take the surface under the cursor out of the selection.") },
    { id: "repair-ctx.drop-shell", label: msg("Remove this shell from selection"), icon: Cuboid, status: "ready", run: dropUnderCursor("shell"), underCursor: true, needsTriangles: true, hint: msg("Take the shell under the cursor out of the selection.") },
    { id: "repair-ctx.expand", label: msg("Expand selection"), icon: SquarePlus, status: "ready", run: expandSelection, keys: "repair-ctx.expand", needsTriangles: true, hint: msg("Add every triangle that shares a corner with the selection.") },
    { id: "repair-ctx.shrink", label: msg("Shrink selection"), icon: SquareMinus, status: "ready", run: shrinkSelection, keys: "repair-ctx.shrink", needsTriangles: true, hint: msg("Drop the selected triangles that share a corner with an unselected one.") },
  ]),
  ...group("repair-context", msg("Mesh"), [
    { id: "repair-ctx.reduce", ...REDUCE },
    { id: "repair-ctx.refine", ...REFINE },
    { id: "repair-ctx.smooth", ...SMOOTH },
    { id: "repair-ctx.z-compensation", ...Z_COMP, label: msg("Z-compensation") },
    { id: "repair-ctx.remesh", ...REMESH },
    { id: "repair-ctx.offset", ...OFFSET, label: msg("Offset selection") },
  ]),
  ...group("repair-context", msg("Holes"), [
    { id: "repair-ctx.close-trivial", label: msg("Close trivial holes"), otherWords: "fill", icon: CircleSmall, status: "ready", run: repairAction("close_trivial_holes"), hint: msg("Fill holes bordered by 3 edges, or by 4 edges that are nearly flat.") },
    { id: "repair-ctx.close-defined", label: msg("Close defined holes"), otherWords: "fill", icon: CircleDashed, status: "ready", run: repairAction("close_defined_holes"), needsTriangles: true, hint: msg("Fill the holes that border the selected triangles.") },
    { id: "repair-ctx.close-all", label: msg("Close all holes"), otherWords: "fill", icon: CircleDot, status: "ready", run: repairAction("close_all_holes"), hint: msg("Fill every hole.") },
    { id: "repair-ctx.stitch", label: msg("Stitch triangles"), icon: Link, status: "ready", run: repairAction("stitch_triangles"), hint: msg("Join open edges that lie within 0.010 mm, closing gaps and cracks.") },
  ]),
  ...group("repair-context", msg("Clean up"), [
    { id: "repair-ctx.detect-intersections", label: msg("Detect self-intersections"), icon: ScanSearch, status: "ready", run: repairAction("detect_self_intersections"), hint: msg("Find the triangles that cut through the part and highlight them.") },
    { id: "repair-ctx.split-intersections", label: msg("Split off self-intersections"), icon: Split, status: "ready", run: repairAction("split_off_self_intersections"), hint: msg("Cut the surface where it crosses itself.") },
    { id: "repair-ctx.self-intersections", label: msg("Remove self-intersections"), icon: SquaresIntersect, status: "ready", run: () => void fixSelfIntersections(), hint: msg("Remove triangles that cut through the part."), needs: 1 },
    { id: "repair-ctx.wrap-surface", label: msg("Wrap part surface"), icon: Package, status: "ready", run: () => void wrapSurface(), hint: msg("Replace the part with its outer surface."), needs: 1 },
    { id: "repair-ctx.remove-problem-areas", label: msg("Remove problem areas"), icon: Eraser, status: "ready", run: () => void removeProblemAreas(), hint: msg("Cut out the damaged parts of the surface."), needs: 1 },
  ]),
  ...group("repair-context", msg("Triangles"), [
    { id: "repair-ctx.remove-selected", label: msg("Remove selected triangles"), icon: Trash, status: "ready", run: removeTriangles, keys: "repair.remove-triangles", needsTriangles: true, hint: msg("Delete the selected triangles.") },
    { id: "repair-ctx.flip-selected", label: msg("Flip selected triangles"), icon: RefreshCcw, status: "ready", run: flipTriangles, needsTriangles: true, hint: msg("Turn the selected triangles to face the other way.") },
    { id: "repair-ctx.fix-flipped", label: msg("Fix flipped triangles"), icon: ArrowDownUp, status: "ready", run: repairAction("fix_flipped_triangles"), hint: msg("Turn triangles that face the wrong way, then make each closed shell face outward.") },
    { id: "repair-ctx.split-non-oriented", label: msg("Split non-oriented edges"), icon: Unlink, status: "ready", run: repairAction("split_non_oriented_edges"), hint: msg("Separate edges whose two triangles face opposite ways.") },
    { id: "repair-ctx.remove-duplicates", label: msg("Remove double triangles"), icon: CopyX, status: "ready", run: () => void removeDuplicateFaces(), hint: msg("Remove triangles that repeat the same three points."), needs: 1 },
    { id: "repair-ctx.remove-degenerate", label: msg("Remove degenerate faces"), icon: TriangleDashed, status: "ready", run: () => void removeDegenerate(), hint: msg("Collapse triangles that have no area."), needs: 1 },
  ]),
  ...group("repair-context", msg("Extract"), [
    { id: "repair-ctx.extract-copy", label: msg("Extract selected triangles as part"), icon: SquareArrowOutUpRight, status: "ready", run: extractCopy, needsTriangles: true, hint: msg("Add the selected triangles as a new part and keep them here too.") },
    { id: "repair-ctx.extract-separate", label: msg("Separate selection as part"), icon: PackageOpen, status: "ready", run: extractSeparate, needsTriangles: true, hint: msg("Move the selected triangles out into a new part.") },
    { id: "repair-ctx.extrude", ...EXTRUDE, label: msg("Extrude surfaces") },
    { id: "repair-ctx.show-triangles", label: msg("Show hidden triangles"), icon: Eye, status: "ready", run: showHidden, keys: "repair-ctx.show-triangles", hint: msg("Show every triangle hidden in this repair again.") },
    { id: "repair-ctx.hide-triangles", label: msg("Hide triangles"), icon: EyeOff, status: "ready", run: () => void hideTriangles(), keys: "repair-ctx.hide-triangles", needsTriangles: true, hint: msg("Hide the selected triangles from the view."), needs: 1 },
  ]),
  ...group("repair-context", "tricky3D", [{ id: "repair-ctx.more", label: msg("More repairs"), icon: Wrench, status: "ready", hint: msg("Repair tools tricky3D has besides the usual ones.") }]),
  ...group("repair-context", msg("Fill"), moreRepairs([
    { id: "repair-ctx.fill-cavities", label: msg("Fill cavities"), icon: Droplet, status: "ready", run: repairAction("fill_cavities"), hint: msg("Fill the closed hollows inside the part.") },
    { id: "repair-ctx.close-curved", label: msg("Close holes along the curvature"), otherWords: "fill", icon: Spline, status: "ready", run: () => void closeHolesCurved(), hint: msg("Fill the holes with patches that carry on the curve of the surface round them, flat holes too."), needs: 1 },
    { id: "repair-ctx.fill-three-edge", label: msg("Fill three-edge holes"), icon: TriangleRight, status: "ready", run: () => void addTriangle(), hint: msg("Fill each hole bordered by three edges with one triangle; with none, close the trivial holes."), needs: 1 },
    { id: "repair-ctx.grow-band", label: msg("Grow a band from a hole edge"), icon: CircleFadingPlus, status: "ready", run: () => void offsetHoleEdge(), hint: msg("Add a band of triangles along an open edge."), needs: 1 },
    { id: "repair-ctx.offset-holes", ...OFFSET_HOLES, label: msg("Offset hole edges…") },
    { id: "repair-ctx.bridge-gap", label: msg("Bridge a gap"), icon: Bridge, status: "ready", run: () => void bridgeGap(), repairActive: editIs("bridge"), hint: msg("Click two open edges that face each other to join them with a strip of triangles."), needs: 1 },
    { id: "repair-ctx.clean-seams", ...CLEAN_SEAMS },
  ])),
  ...group("repair-context", msg("Points and shells"), moreRepairs([
    { id: "repair-ctx.select-criteria", label: msg("Select damaged triangles"), icon: ListFilter, status: "ready", run: () => void selectByCriteria(), hint: msg("Select every damaged triangle."), needs: 1 },
    { id: "repair-ctx.insert-point", label: msg("Add point"), icon: Plus, status: "ready", run: () => void addPoint(), needsTriangles: true, hint: msg("Add a point in the middle of each selected triangle."), needs: 1 },
    { id: "repair-ctx.merge-points", label: msg("Merge duplicate points"), icon: Dot, status: "ready", run: () => void mergeDuplicatePoints(), hint: msg("Merge points that sit on top of each other."), needs: 1 },
    { id: "repair-ctx.remove-tiny-shells", label: msg("Delete small shells"), icon: Shrink, status: "ready", run: () => void removeTinyShells(), hint: msg("Delete shells that are too small to keep."), needs: 1 },
    { id: "repair-ctx.invert-shells", label: msg("Turn inside-out shells"), icon: IterationCcw, status: "ready", run: () => void invertShells(), hint: msg("Turn shells whose volume is negative."), needs: 1 },
    { id: "repair-ctx.extract-shells", label: msg("Selected shells to new part"), icon: PackageOpen, status: "ready", run: () => void extractSelectedShells(), hint: msg("Copy the shells the selected triangles belong to into a new part."), needs: 1 },
  ])),
];

const byId = new Map(FEATURES.map((f) => [f.id, f]));

const childMap = new Map<string, Feature[]>();
for (const f of FEATURES) {
  if (f.parent) childMap.set(f.parent, [...(childMap.get(f.parent) ?? []), f]);
}

export function featureById(id: string): Feature | undefined {
  return byId.get(id);
}

export function childrenOf(id: string): Feature[] {
  return childMap.get(id) ?? [];
}

export function isMenu(f: Feature): boolean {
  return childMap.has(f.id);
}

/**
 * A row or button that opens a menu: entries name it as their parent, or it builds its rows itself. A menu with
 * nothing but Soon entries is one Soon line instead, so nobody opens it for nothing.
 */
export function hasSubmenu(f: Feature): boolean {
  return (isMenu(f) || f.submenu !== undefined) && effectiveStatus(f) === "ready";
}

/** A menu is ready when at least one child is ready; anything else uses its own status. */
export function effectiveStatus(f: Feature): FeatureStatus {
  const kids = f.submenu ? f.submenu().filter((r) => r !== "-") : childrenOf(f.id);
  if (kids.length === 0) return f.status;
  return kids.some((k) => effectiveStatus(k) === "ready") ? "ready" : "soon";
}

export function soonMessage(f: Feature): string {
  return t("{label} is coming in a future version.", { label: labelOf(f) });
}

/** The entry's name and its hint in the current language. */
export const labelOf = (f: Feature): string => t(f.label);
export const hintOf = (f: Feature): string | undefined => f.hintNow?.() ?? (f.hint && t(f.hint));

/**
 * Why a ready entry cannot run right now, or null when it can: a main-document command while repair mode or Boolean
 * operations is open (`booleanOpen`), an entry that needs selected triangles while none is selected, or a "this triangle" entry when the repair context
 * menu did not open on a triangle (`triangle`, from the menu's state). Such entries show greyed out with the reason
 * in their tooltip, and a click only shows the reason. Soon entries are never blocked: they have their own message.
 */
export function blockedReason(
  f: Feature,
  r: Pick<RepairState, "session"> = useRepair.getState(),
  triangle: number | null | undefined = useUi.getState().contextMenu?.triangle,
  booleanOpen: boolean = isBooleanOpen(),
): string | null {
  if (effectiveStatus(f) === "soon") return null;
  if (f.outsideRepair && r.session) return CLOSE_REPAIR_FIRST;
  if (f.outsideRepair && booleanOpen) return CLOSE_BOOLEAN_FIRST;
  if (f.outsideRepair && isLibraryOpen()) return CLOSE_LIBRARY_FIRST;
  if (f.outsideRepair && isMeasureOpen()) return CLOSE_MEASURE_FIRST;
  if (f.outsideRepair && isLabelOpen()) return CLOSE_LABEL_FIRST;
  if (f.needsTriangles && (r.session?.selectedCount ?? 0) === 0) return SELECT_TRIANGLES_FIRST;
  if (f.onRow && !ui().contextMenu?.loose) return PICK_PIECE_FIRST;
  if (f.underCursor && typeof triangle !== "number") return PICK_TRIANGLE_FIRST;
  return f.unavailable?.(store()) ?? null;
}

export const PICK_PIECE_FIRST = msg("Right-click a loose piece in the parts tree");
export const NEEDS_PART = msg("Select a part first");
export const NEEDS_PARTS = msg("Select at least 2 parts first");

/** The modes with a tab of their own: whether each is open, and its name. */
const MODES: Partial<Record<TabId, { open(): boolean; name: string }>> = {
  repair: { open: isRepairing, name: msg("repair mode", "Open … first") },
  "repair-context": { open: isRepairing, name: msg("repair mode", "Open … first") },
  boolean: { open: isBooleanOpen, name: msg("Boolean operations", "Open … first") },
  manipulate: { open: isManipulateOpen, name: msg("Manipulate mesh", "Open … first") },
  library: { open: isLibraryOpen, name: msg("the part library", "Open … first") },
  measure: { open: isMeasureOpen, name: msg("Measure", "Open … first") },
  label: { open: isLabelOpen, name: msg("label generation", "Open … first") },
  analysis: { open: isAnalysisOpen, name: msg("an analysis", "Open … first") },
};

/**
 * What an entry still needs before it can run, for Find a command, which lists every command wherever it sits: its
 * mode open, or parts selected (a mode's command with `needs` opens the mode on the selected part), else blockedReason.
 */
export function missingFor(f: Feature, selected = store().selection.length): string | null {
  if (effectiveStatus(f) === "soon") return null;
  const mode = MODES[f.tab];
  if (mode && !mode.open()) {
    if (!f.needs) return t("Open {mode} first", { mode: t(mode.name, {}, "Open … first") });
  } else {
    const blocked = blockedReason(f);
    if (blocked || mode) return blocked;
  }
  if (!f.needs || selected >= f.needs) return null;
  return f.needs === 1 ? NEEDS_PART : NEEDS_PARTS;
}

/** The key that runs it now, as menus show it; undefined when it has none. */
export const shortcutOf = (f: Feature): string | undefined => shortcutText(f.keys);

/** The ribbon's right-click › Help for this command: its page, or in a few words what it does when it needs none. */
export function helpFor(f: Feature): void {
  // A menu has the page of the first of its commands that has one.
  const topic = topicOf(f.id) ?? childrenOf(f.id).map((c) => topicOf(c.id)).find((t) => t !== null);
  if (effectiveStatus(f) === "soon") toast(soonMessage(f));
  else if (topic) ui().openHelp(topic);
  else toast(hintOf(f) ?? labelOf(f));
}

/** Tooltip text: the soon message, or the label with its shortcut and hint (the reason it is blocked, if it is). */
export function tooltipFor(f: Feature, blocked: string | null = null): string {
  if (effectiveStatus(f) === "soon") return soonMessage(f);
  const key = shortcutOf(f);
  const name = key ? `${labelOf(f)} (${key})` : labelOf(f);
  const detail = blocked ? t(blocked) : hintOf(f);
  return detail ? `${name} — ${detail}` : name;
}

/** Status-bar text while the pointer is over an entry: the soon message, the reason it is blocked, or its hint. */
export function hoverHintFor(f: Feature, blocked: string | null = null): string {
  return effectiveStatus(f) === "soon" ? soonMessage(f) : ((blocked && t(blocked)) || hintOf(f) || labelOf(f));
}

/** True when Settings → "Hide unavailable features" should hide this entry. */
export function isHidden(f: Feature, hideSoon: boolean): boolean {
  return hideSoon && effectiveStatus(f) === "soon";
}

/**
 * What a click does: soon entries (menus too) toast, blocked entries toast why (blockedReason), ready entries run.
 * Menus are opened by the UI, not here.
 */
export function activate(f: Feature) {
  if (effectiveStatus(f) === "soon") {
    toast(soonMessage(f));
    return;
  }
  const blocked = blockedReason(f);
  if (blocked) {
    toast(blocked);
    return;
  }
  const coloured = f.rebuilds && !isRepairing() ? colouredTargets() : [];
  if (coloured.length > 0) void mayDropColours(coloured, f.label).then((yes) => yes && f.run?.());
  else f.run?.();
}

export function runFeature(id: string) {
  const f = featureById(id);
  if (f) activate(f);
}

/** The tabs whose entries only show in repair mode, and those of either mode. */
const REPAIR_TABS: readonly TabId[] = ["repair", "repair-context"];
const MODE_TABS: readonly TabId[] = [...REPAIR_TABS, "boolean", "manipulate", "library", "measure", "label"];

/** Registry mistakes that would otherwise only show up by clicking around. Logged in development. */
export function registryProblems(): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const f of FEATURES) {
    if (seen.has(f.id)) problems.push(`duplicate id ${f.id}`);
    seen.add(f.id);
    if (f.parent && !byId.has(f.parent)) problems.push(`${f.id}: unknown parent ${f.parent}`);
    if (f.parent && byId.get(f.parent)?.tab !== f.tab) problems.push(`${f.id}: tab differs from its menu`);
    if (!REPAIR_TABS.includes(f.tab) && (f.repairActive || f.needsTriangles)) problems.push(`${f.id}: repair mode state outside the repair tabs`);
    if (f.dropdown && (isMenu(f) || !f.run)) problems.push(`${f.id}: a split button needs a run and no children`);
    if (f.underCursor && f.tab !== "repair-context") problems.push(`${f.id}: only the repair context menu has a triangle under the cursor`);
    if (f.booleanActive && f.tab !== "boolean") problems.push(`${f.id}: Boolean operations state outside its tab`);
    if (f.measureActive && f.tab !== "measure") problems.push(`${f.id}: Measure state outside its tab`);
    if (f.labelActive && f.tab !== "label") problems.push(`${f.id}: label generation state outside its tab`);
    if (MODE_TABS.includes(f.tab) && f.outsideRepair) problems.push(`${f.id}: a mode's entry cannot be blocked in its mode`);
    if (isMenu(f) || f.submenu) {
      if (f.run) problems.push(`${f.id}: a menu cannot have run`);
      if (isMenu(f) && f.submenu) problems.push(`${f.id}: a menu builds its rows or has children, not both`);
      continue;
    }
    if (f.status === "ready" && !f.run) problems.push(`${f.id}: ready but has no run`);
    if (f.status === "soon" && f.run) problems.push(`${f.id}: soon but has a run`);
  }
  return problems;
}

if (import.meta.env.DEV) {
  for (const p of registryProblems()) console.error(`[features] ${p}`);
}
