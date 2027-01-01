// Running a solid tool (src/shape/ipc.ts) on parts, with the busy box's progress and Cancel, and adding its results as
// one undo step. The mesh operations' rules hold (src/ops/meshOps.ts): one at a time, none in repair mode, nothing
// added when the run was cancelled or the parts changed meanwhile.
import { busyJob, refusedNow, targetsOr } from "../arrange/session";
import type { CutScope } from "../clip";
import { multiply, translationMatrix } from "../matrix";
import { partBounds } from "../mesh";
import { primeMeshCaches } from "../meshCache";
import { commit, CUT_WORDS, cutDoneMessage, cutName, leftOutMessage, noCutMessage, scopeTargets, targetProblem, unitCutPlane, type Plan } from "../ops/meshOps";
import type { CutPlane } from "../ops/types";
import { CANCELLED } from "../repair/ipc";
import { useStore, type Part } from "../store";
import { toast, useUi } from "../ui";
import { runShape, type ShapeResult } from "./ipc";
import type { BasePlateSettings, FreeCutSettings, GrooveSettings, PerforationSettings, PinSettings, ShapeTool } from "./types";
import { msg, namesOf, t, tn } from "../texts";

/** A joined plate reaches 0.2 mm up into the parts (src-tauri/src/ops/base_plate.rs); one that starts higher does not touch it. */
const REACH = 0.15;

/** At most this many parts are named in one message. */
const NAMED = 3;

/** What the tool says about the parts, each said once with the parts it is about; null for nothing. */
export function notesText(parts: readonly Pick<Part, "name">[], results: readonly Pick<ShapeResult, "notes">[]): string | null {
  const said = new Map<string, string[]>();
  results.forEach((r, i) => r.notes.forEach((text) => said.set(text, [...(said.get(text) ?? []), parts[i].name])));
  if (said.size === 0) return null;
  return [...said].map(([text, names]) => `${namesOf(names, NAMED)}: ${text}`).join("\n");
}

const partMeshes = (inputs: readonly Part[]) => inputs.map(({ name, mesh, matrix }) => ({ name, mesh, matrix }));

/** Runs `tool` on `inputs`; null when it was cancelled, failed (said in a toast) or the parts changed meanwhile. */
export function shapeJob(label: string, tool: ShapeTool, inputs: readonly Part[]): Promise<ShapeResult[] | null> {
  return busyJob(label, inputs, (job, onProgress) => runShape(partMeshes(inputs), tool, job, onProgress));
}

/** What became of a cut: whether it cut a part, and when it did not, why (null when it was cancelled or could not start). */
export interface CutOutcome {
  cut: boolean;
  refused: string | null;
}

const NOT_CUT: CutOutcome = { cut: false, refused: null };

/**
 * Cuts each part of the scope with `tool`: its two pieces take its place, all as one undo step `label`, and are
 * selected, or with `insideOnly` just the piece from inside the outline, so that it stands out.
 */
async function runCutTool(label: string, tool: ShapeTool, scope: CutScope, missed: string, insideOnly = false): Promise<CutOutcome> {
  if (refusedNow(label)) return NOT_CUT;
  const t = scopeTargets(useStore.getState(), scope);
  const problem = targetProblem(t, CUT_WORDS, scope);
  if (problem) {
    toast(problem.message, problem.kind);
    return NOT_CUT;
  }
  // A setting Rust refuses, such as an outline that crosses itself, fails the whole run.
  let failed: string | null = null;
  const results = await busyJob(label, t.parts, (job, onProgress) =>
    runShape(partMeshes(t.parts), tool, job, onProgress).catch((err: unknown) => {
      if (typeof err === "string" && err !== CANCELLED) failed = err;
      throw err;
    }),
  );
  if (!results) return { cut: false, refused: failed };
  const plan: Plan = { groups: [] };
  t.parts.forEach((p, i) => {
    const { pieces } = results[i];
    if (pieces.length > 0) plan.groups.push({ removeIds: [p.id], made: pieces.map(({ side, result }) => ({ name: cutName(p.name, side === "above" ? "above" : "below"), result, unselected: insideOnly && side !== "above" })) });
  });
  const cut = plan.groups.length > 0;
  if (cut) {
    commit(plan, t.parts, label);
    toast(cutDoneMessage(plan));
  }
  const notes = [notesText(t.parts, results), leftOutMessage(t, CUT_WORDS.past)].filter(Boolean).join("\n");
  if (notes) toast(notes, "warn");
  else if (!cut) toast(missed);
  return { cut, refused: cut ? null : notes || missed };
}

/** What holds the two pieces of a plane cut together: pins with their holes, or a ridge with its groove. */
export type Joint = { pins: PinSettings } | { groove: GrooveSettings };

/** Plane cut with Pins or a groove on. */
export function runJointCut(plane: CutPlane, scope: CutScope, gap: number, joint: Joint): Promise<CutOutcome> {
  const unit = unitCutPlane(plane);
  if (!unit) {
    toast(t("The cut plane is not valid. Pick a clip plane or enter a position."), "error");
    return Promise.resolve(NOT_CUT);
  }
  return "pins" in joint
    ? runCutTool(t("Cut with pins"), { type: "pins", ...unit, gap, pins: joint.pins }, scope, noCutMessage(scope))
    : runCutTool(t("Cut with a groove"), { type: "groove", ...unit, gap, groove: joint.groove }, scope, noCutMessage(scope));
}

export function runFreeCut(settings: FreeCutSettings, scope: CutScope): Promise<CutOutcome> {
  return runCutTool(t("Free cut"), { type: "free-cut", ...settings }, scope, t("The outline does not cut any of the parts in two."), true);
}

/** Opens the tool's window for the selected parts, or says why not. */
export function openShapeTool(kind: "perforation" | "base-plate"): void {
  const label = kind === "perforation" ? t("Add perforation") : t("Generate base plate");
  if (refusedNow(label)) return;
  if (kind === "perforation" ? targetsOr(msg("perforate", "to do"), msg("perforated", "done")) : targetsOr(msg("put a plate under", "to do"), msg("given a plate", "done"))) useUi.getState().openDialog({ kind });
}

/** Add perforation: each selected part with its holes, all as one undo step. */
export async function runPerforation(settings: PerforationSettings): Promise<boolean> {
  if (refusedNow(t("Add perforation"))) return false;
  const inputs = targetsOr(msg("perforate", "to do"), msg("perforated", "done"));
  if (!inputs) return false;
  const results = await shapeJob(t("Add perforation"), { type: "perforation", ...settings }, inputs);
  if (!results) return false;
  const groups = inputs.flatMap((p, i) => (results[i].pieces.length > 0 ? [{ removeIds: [p.id], made: [{ name: p.name, result: results[i].pieces[0].result }] }] : []));
  if (groups.length > 0) commit({ groups }, inputs, msg("Add perforation"));
  const notes = notesText(inputs, results);
  if (notes) toast(notes, "warn");
  return groups.length > 0;
}

/**
 * Generate base plate: under each selected part or one under all of them, joined or as a part of its own, as one undo
 * step. The parts stay where they are unless they are to be raised by the plate's thickness.
 */
export async function runBasePlate(settings: BasePlateSettings): Promise<boolean> {
  const label = t("Generate base plate");
  if (refusedNow(label)) return false;
  const all = targetsOr(msg("put a plate under", "to do"), msg("given a plate", "done"));
  if (!all) return false;
  // A joined common plate only holds the parts that stand on it.
  const floor = Math.min(...all.map((p) => partBounds(p)?.min[2] ?? Infinity));
  const inputs = settings.join && settings.common ? all.filter((p) => (partBounds(p)?.min[2] ?? Infinity) < floor + REACH) : all;
  const floating = all.filter((p) => !inputs.includes(p));
  const results = await shapeJob(label, { type: "base-plate", ...settings }, inputs);
  if (!results) return false;
  const groupsOf = settings.common ? [inputs] : inputs.map((p) => [p]);
  const made = groupsOf.flatMap((parts, i) => (results[i].pieces.length > 0 ? [{ parts, result: results[i].pieces[0].result }] : []));
  if (settings.join) {
    if (made.length > 0) commit({ groups: made.map(({ parts, result }) => ({ removeIds: parts.map((p) => p.id), made: [{ name: parts.length === 1 ? parts[0].name : `${parts[0].name} and ${parts.length - 1} more`, result }] })) }, inputs, label);
  } else if (made.length > 0) {
    const up = settings.raise ? settings.thickness : 0;
    const raised = new Map(made.flatMap(({ parts }) => parts.map((p): [string, number[]] => [p.id, multiply(translationMatrix([0, 0, up]), p.matrix)])));
    const plates = made.map(({ parts, result }) => {
      primeMeshCaches(result.mesh, { stats: result.stats, edges: result.edges });
      return { name: parts.length === 1 ? `${parts[0].name} base plate` : "Base plate", mesh: result.mesh, ...(parts[0].group ? { group: parts[0].group } : {}) };
    });
    useStore.getState().arrangeParts(up > 0 ? raised : new Map(), plates, label);
  }
  const notes = [
    notesText(settings.common ? [{ name: t("The parts") }] : inputs, results.slice(0, groupsOf.length)),
    floating.length > 0 ? tn("{names}: higher than the plate, so left as it is. Put on platform first.", "{names}: higher than the plate, so left as they are. Put on platform first.", floating.length, { names: namesOf(floating.map((p) => p.name), NAMED) }) : null,
  ].filter(Boolean).join("\n");
  if (notes) toast(notes, "warn");
  return made.length > 0;
}
