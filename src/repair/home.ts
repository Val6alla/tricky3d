// Repair commands that used to sit on the Home tab and now live in the Repair tab and the repair right-click menu
// (Home › Prepare keeps Run repair script, and the part menu Repair many parts at once). Each one uses the open repair
// session, or opens one on the selected part first, then runs a repair action in Rust through runAction: off the
// window's thread, with progress and Cancel, and one inner undo step when the mesh changed. The local edits and the
// selections that need the whole mesh (Select by criteria, Find overlapping triangles) are actions of their own in
// src-tauri/src/repair; this file only picks which one to run.
import { CLOSE_BOOLEAN_FIRST, isBooleanOpen } from "../boolean/session";
import { browserOnly } from "../io/files";
import { meshOperationRunning, runMeshOperation, WAIT_MESSAGE } from "../ops/meshOps";
import { useStore, type Replacement } from "../store";
import { toast, useUi } from "../ui";
import { checkFromStatus, primeCheck } from "./badges";
import { carryColours, coloursOf, lookOf, startColours } from "./colours";
import { toggleCutMode } from "./cut/session";
import { runRepair } from "./ipc";
import { toggleBridge } from "./bridge";
import { toggleMoveNodes } from "./nodes";
import { togglePiece } from "./pieces";
import { loadScripts, scriptById } from "./scripts";
import {
  CLOSE_REPAIR_FIRST,
  SELECT_PART_FIRST,
  SELECT_TRIANGLES_FIRST,
  enterRepair,
  extractShells,
  hideSelectedTriangles,
  isRepairing,
  keepShape,
  refreshStatus,
  runAction,
  withRepairSession as openRepairSession,
} from "./session";
import { useRepair } from "./store";
import type { ActionId, RepairStatus } from "./types";
import { nextJob } from "../jobs";
import { t, tn } from "../texts";
import { scriptName } from "./format";

const DEFAULT_SCRIPT = "builtin.default";

/** Runs `fn` in the open repair session, or opens one on the selected part first. */
export function withRepairSession(fn: () => void | Promise<void>): Promise<void> {
  if (!isRepairing() && isBooleanOpen()) {
    toast(CLOSE_BOOLEAN_FIRST);
    return Promise.resolve();
  }
  if (!isRepairing() && meshOperationRunning()) {
    toast(WAIT_MESSAGE);
    return Promise.resolve();
  }
  return openRepairSession(fn);
}

function damageText(status: RepairStatus): string {
  // As before the languages: "1 holes" too.
  const rows: [number, string][] = [
    [status.borderEdges, tn("{n} border edges", "{n} border edges", status.borderEdges)],
    [status.holes, tn("{n} holes", "{n} holes", status.holes)],
    [status.invertedTriangles, tn("{n} inverted triangles", "{n} inverted triangles", status.invertedTriangles)],
    [status.degenerateTriangles, tn("{n} degenerate faces", "{n} degenerate faces", status.degenerateTriangles)],
    [status.nonManifoldEdges, tn("{n} non-manifold edges", "{n} non-manifold edges", status.nonManifoldEdges)],
  ];
  const problems = rows.filter(([n]) => n > 0).map(([, text]) => text);
  if (problems.length === 0 && status.closed && status.oriented) return t("No damage warnings: mesh is closed and oriented.");
  return problems.length > 0 ? t("Damage warnings: {problems}.", { problems: problems.join(", ") }) : t("Damage warnings: mesh is open or not oriented.");
}

function countText(status: RepairStatus): string {
  return [
    t("Border edges {n}", { n: status.borderEdges }),
    t("Holes {n}", { n: status.holes }),
    t("Inv. orientation {n}", { n: status.invertedTriangles }),
    t("Degenerate faces {n}", { n: status.degenerateTriangles }),
    t("Non-manifold edges {n}", { n: status.nonManifoldEdges }),
  ].join(", ");
}

async function withStatus(): Promise<RepairStatus | null> {
  if (!useRepair.getState().session?.status) await refreshStatus();
  return useRepair.getState().session?.status ?? null;
}

export function damageWarnings(): Promise<void> {
  return withRepairSession(async () => {
    useRepair.getState().setPanelTab("status");
    useRepair.getState().setHighlight({ holes: true, triangles: true, degenerate: true, errors: true });
    const status = await withStatus();
    toast(status ? damageText(status) : t("Damage warnings are not available yet."));
  });
}

export function problemCounts(): Promise<void> {
  return withRepairSession(async () => {
    useRepair.getState().setPanelTab("status");
    await refreshStatus();
    const status = useRepair.getState().session?.status;
    toast(status ? countText(status) : t("Problem counts are not available yet."));
  });
}

export function shellList(): Promise<void> {
  return withRepairSession(() => {
    useRepair.getState().setPanelTab("shells");
  });
}

/** Modify › Edit shells ▸ Extract shells manually: repair mode with the Shell tool and the shell list. */
export function extractShellsByHand(): Promise<void> {
  return withRepairSession(() => {
    useRepair.getState().setSelectTool("shell");
    useRepair.getState().setPanelTab("shells");
    toast(t("Click the shells to take out, then Extract parts › Selected shells to new part."));
  });
}

/** Selects every damaged triangle; the action's message says how many. */
export function selectByCriteria(): Promise<void> {
  return withRepairSession(() => runAction("select_problem_triangles", {}, new Uint32Array(0)));
}

/** Selects the triangles that cross or repeat others over the whole part, and highlights the crossing ones. */
export function findOverlaps(): Promise<void> {
  return withRepairSession(() => runAction("find_overlaps", {}, new Uint32Array(0)));
}

export function hideTriangles(): Promise<void> {
  return withRepairSession(() => {
    const result = hideSelectedTriangles();
    if (result.kind === "hidden") toast(t("Hidden {n} triangles. Right-click › Show hidden triangles brings them back.", { n: result.count }));
    else if (result.kind === "shown") toast(t("All triangles shown."));
    else toast(SELECT_TRIANGLES_FIRST);
  });
}

/** Every hole, or those that border the selection, filled to carry on the curve of the surface round it. */
export function closeHolesCurved(): Promise<void> {
  return withRepairSession(() => runAction("close_holes_curved"));
}

/** Bridge a gap: click two open edges to join them with a strip. A second click turns it off. */
export function bridgeGap(): Promise<void> {
  return withRepairSession(toggleBridge);
}

export function offsetHoleEdge(): Promise<void> {
  return withRepairSession(() => runAction("grow_hole_band"));
}

const cleanup = (id: Parameters<typeof runAction>[0]) => () => withRepairSession(() => runAction(id));

export const removeDuplicateFaces = cleanup("remove_double_triangles");
export const removeDegenerate = cleanup("remove_degenerate_faces");
export const mergeDuplicatePoints = cleanup("sanitize_duplicate_nodes");
export const removeTinyShells = cleanup("remove_tiny_shells");
export const fixSelfIntersections = cleanup("remove_self_intersections");
export const removeProblemAreas = cleanup("remove_problem_areas");
export const invertShells = cleanup("invert_negative_shells");
export const wrapSurface = cleanup("wrap_part_surface");

export function refineTriangles(): Promise<void> {
  return withRepairSession(() => runAction("subdivide_triangles"));
}

/** Fills three-edge holes with a triangle each; with none, closes trivial holes. */
export function addTriangle(): Promise<void> {
  return withRepairSession(() => runAction("add_triangle"));
}

/** An action that works on the selected triangles only. */
function editSelected(id: ActionId): Promise<void> {
  return withRepairSession(async () => {
    if ((useRepair.getState().session?.selectedCount ?? 0) === 0) {
      toast(SELECT_TRIANGLES_FIRST);
      return;
    }
    await runAction(id);
  });
}

export function addPoint(): Promise<void> {
  return editSelected("add_point");
}

/** Move nodes: drag a vertex under the pointer; its triangles follow. A second click turns it off. */
export function moveNodes(): Promise<void> {
  return withRepairSession(toggleMoveNodes);
}

/** Cut surfaces: the cutting mode, with its panel on the right. A second click leaves it. */
export function cutSurfaces(): Promise<void> {
  return withRepairSession(toggleCutMode);
}

export function extractSelectedShells(): Promise<void> {
  return withRepairSession(() => extractShells());
}

export function runRepairScript(): Promise<void> {
  return withRepairSession(() => {
    useUi.getState().openDialog({ kind: "repair-script-picker" });
  });
}

export function editRepairScripts(): Promise<void> {
  return withRepairSession(() => {
    useRepair.getState().setPanelTab("scripts");
  });
}

export async function batchRepair(): Promise<void> {
  if (isRepairing()) {
    toast(CLOSE_REPAIR_FIRST);
    return;
  }
  if (isBooleanOpen()) {
    toast(CLOSE_BOOLEAN_FIRST);
    return;
  }
  if (browserOnly(t("Repair"))) return;
  await runMeshOperation(t("Repair"), t("Could not repair the parts."), async () => {
    if (!(await loadScripts())) return;
    const script = scriptById(DEFAULT_SCRIPT);
    if (!script) {
      toast(t("Default repair could not be loaded."));
      return;
    }
    const store = useStore.getState();
    const chosen = new Set(store.selection);
    const targets = store.parts.filter((p) => !p.locked && (chosen.size === 0 || chosen.has(p.id)) && p.mesh.indices.length >= 3);
    if (targets.length === 0) {
      const lockedLeft = store.parts.some((p) => p.locked && (chosen.size === 0 || chosen.has(p.id)));
      toast(lockedLeft ? t("Locked parts were left as they are.") : SELECT_PART_FIRST);
      return;
    }
    const replacements: Replacement[] = [];
    let pictured = 0;
    for (const part of targets) {
      startColours(part.mesh, part);
      const run = await runRepair(part.mesh, script.actions, {
        job: nextJob(),
        label: scriptName(script),
        selection: new Uint32Array(0),
        withStatus: true,
        checkShape: true,
        ...(coloursOf(part.mesh) && { withOrigin: true }),
      });
      if (run.changed) carryColours(part.mesh, run.mesh, run.origin ?? null, part.color);
      const shape = run.shape;
      if (shape?.alarming) {
        if (run.changed) keepShape(run.mesh, shape);
        const show = () => {
          const repaired = useStore.getState().parts.find((p) => p.mesh === run.mesh);
          if (!repaired) {
            toast(t("That part no longer exists."));
            return;
          }
          if (useRepair.getState().session?.partId !== repaired.id) enterRepair(repaired.id);
          if (useRepair.getState().session?.partId === repaired.id) togglePiece(0);
        };
        toast(`"${part.name}": ${shape.summary[0]}`, "warn", run.changed && shape.loose.length > 0 ? { label: t("Show piece"), run: show } : undefined);
      }
      if (!run.changed) {
        if (run.status) primeCheck(part.mesh, checkFromStatus(run.status));
        continue;
      }
      if (run.status) primeCheck(run.mesh, checkFromStatus(run.status));
      if (part.paint) pictured++;
      replacements.push({
        remove: [part.id],
        add: [
          {
            name: part.name,
            mesh: run.mesh,
            matrix: [...part.matrix],
            color: part.color,
            visible: part.visible,
            transparent: part.transparent,
            locked: part.locked,
            packing: part.packing,
            loose: shape?.loose,
            source: part.source,
            ...lookOf(run.mesh, part),
          },
        ],
      });
    }
    const n = replacements.length;
    if (n > 0) {
      useStore.getState().replaceParts(replacements, n === 1 ? t("Repair {name}", { name: replacements[0].add[0].name }) : t("Repair {n} parts", { n }));
    }
    toast(n === 0 ? t("No parts were repaired.") : n === 1 ? t("Repaired 1 part.") : t("Repaired {n} parts.", { n }));
    if (pictured > 0) toast(tn("The pictures of {n} part became one colour per triangle. Undo brings them back.", "The pictures of {n} parts became one colour per triangle. Undo brings them back.", pictured), "warn");
  });
}
