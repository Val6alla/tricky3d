// Fitting parts to each other: match a reference part by two clicked faces, convert inches and millimetres, and move to
// the platform's front-left corner. All of it goes into the parts' matrices, exactly, as one undo step.
import { create } from "zustand";
import { multiply, scaleAbout, translationMatrix } from "../matrix";
import { partBounds, unionBounds } from "../mesh";
import { useStore, type Part, type Vec3 } from "../store";
import { transformTargets } from "../transformTools";
import { toast, useUi } from "../ui";
import { refusedNow, targetsOr } from "./session";
import { msg, t, tn } from "../texts";

/** How the first face ends up to the second: facing the same way, facing it, or lying on it. */
export type FaceMatch = "parallel" | "opposite" | "stack";

export interface FaceHit {
  partId: string;
  point: Vec3;
  /** Unit, world space. */
  normal: Vec3;
}

export const FACE_MATCHES: readonly FaceMatch[] = ["parallel", "opposite", "stack"];
const LABELS: Record<FaceMatch, string> = { parallel: msg("Make faces parallel"), opposite: msg("Turn faces to each other"), stack: msg("Put face on face") };

/** The parts that move and the face clicked on them, while the click on the reference part is awaited. */
export const useFit = create<{ first: (FaceHit & { ids: string[] }) | null }>(() => ({ first: null }));

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(...a);
  return [a[0] / n, a[1] / n, a[2] / n];
};

/** The shortest turn about `pivot` that takes direction `a` to `b` (both unit). */
export function turnTo(a: Vec3, b: Vec3, pivot: Vec3): number[] {
  // A quaternion from the half-way direction; straight back needs any axis at right angles to `a`.
  let q: [Vec3, number] = [cross(a, b), 1 + dot(a, b)];
  if (q[1] < 1e-12) {
    const k = a.map(Math.abs).indexOf(Math.min(...a.map(Math.abs)));
    q = [unit(cross(a, [0, 1, 2].map((i) => (i === k ? 1 : 0)) as Vec3)), 0];
  }
  const n = Math.hypot(...q[0], q[1]);
  const [x, y, z] = q[0].map((v) => v / n);
  const w = q[1] / n;
  // prettier-ignore
  const turn = [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    0, 0, 0, 1,
  ];
  return multiply(translationMatrix(pivot), multiply(turn, translationMatrix([-pivot[0], -pivot[1], -pivot[2]])));
}

/** The move that matches the face `from` to the face `to`. Stacked, the first clicked point lands on the second. */
export function matchMove(how: FaceMatch, from: Pick<FaceHit, "point" | "normal">, to: Pick<FaceHit, "point" | "normal">): number[] {
  const n = unit(to.normal);
  const turn = turnTo(unit(from.normal), how === "parallel" ? n : [-n[0], -n[1], -n[2]], from.point);
  if (how !== "stack") return turn;
  return multiply(translationMatrix([0, 1, 2].map((k) => to.point[k] - from.point[k]) as Vec3), turn);
}

export function startMatch(how: FaceMatch): void {
  if (refusedNow(LABELS[how])) return;
  const { viewTool, setViewTool } = useUi.getState();
  useFit.setState({ first: null });
  const tool = `match-${how}` as const;
  setViewTool(viewTool === tool ? null : tool);
}

/** Both clicks: the first on a face of the part to move (the whole selection when it is selected), then the reference. */
export function matchClick(how: FaceMatch, hit: FaceHit): void {
  const { parts, selection, setPartMatrices } = useStore.getState();
  const first = useFit.getState().first;
  // Undone or deleted meanwhile: start again with this click.
  if (!first || !first.ids.every((id) => parts.some((p) => p.id === id))) {
    const part = parts.find((p) => p.id === hit.partId);
    if (!part) return;
    if (part.locked) return toast(t("Locked parts cannot be moved. Unlock it first."), "warn");
    const together = selection.includes(part.id) ? transformTargets(useStore.getState()).parts.map((p) => p.id) : [part.id];
    useFit.setState({ first: { ...hit, ids: together } });
    return toast(tn("Now click the face to match on another part. This part moves to it.", "Now click the face to match on another part. The {n} selected parts move to it.", together.length));
  }
  if (first.ids.includes(hit.partId)) return toast(t("Click a face of a part that does not move."));
  const move = matchMove(how, first, hit);
  useFit.setState({ first: null });
  useUi.getState().setViewTool(null);
  setPartMatrices(new Map(parts.filter((p) => first.ids.includes(p.id)).map((p) => [p.id, multiply(move, p.matrix)])), LABELS[how]);
}

const MM_PER_INCH = 25.4;

/** Several parts are scaled as one thing about the middle of their common box's floor, so they still fit together. */
export function unitMatrices(parts: readonly Part[], factor: number): Map<string, number[]> {
  const box = unionBounds(parts.map(partBounds));
  if (!box) return new Map();
  const scale = scaleAbout([factor, factor, factor], [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.min[2]]);
  return new Map(parts.map((p) => [p.id, multiply(scale, p.matrix)]));
}

/** Convert units: "inch" makes a part read as millimetres but drawn in inches 25.4 times larger, "mm" the opposite. */
export function convertUnits(from: "inch" | "mm"): void {
  if (refusedNow(t("Convert units"))) return;
  const parts = targetsOr(msg("convert", "to do"), msg("converted", "done"));
  if (parts) useStore.getState().setPartMatrices(unitMatrices(parts, from === "inch" ? MM_PER_INCH : 1 / MM_PER_INCH), from === "inch" ? msg("Convert inch to mm") : msg("Convert mm to inch"));
}

/** Moves the selection, as one thing, to the platform's front-left corner. Heights stay. */
export function moveFrontLeft(): void {
  if (refusedNow(t("Move to front-left corner"))) return;
  const parts = targetsOr(msg("move", "to do"), msg("moved", "done"));
  const box = parts && unionBounds(parts.map(partBounds));
  if (!parts || !box) return;
  if (box.min[0] === 0 && box.min[1] === 0) return toast(t("The parts are already in place."));
  const move = translationMatrix([-box.min[0], -box.min[1], 0]);
  useStore.getState().setPartMatrices(new Map(parts.map((p) => [p.id, multiply(move, p.matrix)])), msg("Move to front-left corner"));
}
