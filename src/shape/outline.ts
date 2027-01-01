// The outline of a free cut, drawn in the view (viewport/outlineLayer.ts): a polygon click by click, a rectangle from
// corner to corner, a circle from its middle to its rim. Kept as points in a plane square to the view as it was at the
// first click, in mm, through the middle of the parts to cut, so it stays where it was drawn when the view turns. View state only: not undoable, not saved.
import { create } from "zustand";
import { normalized, useClip } from "../clip";
import { cutTargets } from "../ops/meshOps";
import { useStore, type Vec3 } from "../store";
import { groupBox } from "../transformTools";
import { toast, useUi, type OutlineTool } from "../ui";
import { viewport } from "../viewport/api";
import type { Outline } from "./types";
import { msg, t } from "../texts";

type P2 = [number, number];
type Frame = Pick<Outline, "at" | "u" | "v">;

interface OutlineState {
  frame: Frame | null;
  /** The corners so far; of a rectangle and a circle all of them, once drawn. */
  points: P2[];
  /** Where the pointer is while an outline is being drawn. */
  cursor: P2 | null;
  done: boolean;
}

const EMPTY: OutlineState = { frame: null, points: [], cursor: null, done: false };

export const useOutline = create<OutlineState>(() => EMPTY);

const CIRCLE_SIDES = 64;
/** A click this near the first corner (px) closes the polygon. */
const CLOSE_PX = 10;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** The projection to go back to when the Free cut tab closes. */
let before: "perspective" | "orthographic" | null = null;

/** The Free cut tab opened: without perspective the outline lies over the part as it will be cut. */
export function openOutline(): void {
  const { view, setView } = useStore.getState();
  before = view.projection;
  if (view.projection !== "orthographic") setView({ projection: "orthographic" });
}

export function closeOutline(): void {
  clearOutline();
  const tool = useUi.getState().viewTool;
  if (tool && isOutlineTool(tool)) useUi.getState().setViewTool(null);
  if (before && before !== useStore.getState().view.projection) useStore.getState().setView({ projection: before });
  before = null;
}

export const isOutlineTool = (tool: string | null): tool is OutlineTool => tool === "cut-polygon" || tool === "cut-rectangle" || tool === "cut-circle";

export function clearOutline(): void {
  useOutline.setState(EMPTY);
}

/** Starts an outline anew. */
export function drawOutline(tool: OutlineTool): void {
  clearOutline();
  useUi.getState().setViewTool(tool);
}

/** What to do in the view for each shape: the panel and the status bar say it. */
export const OUTLINE_HINTS: Record<OutlineTool, string> = {
  "cut-polygon": msg("Click the corners of the outline. Click the first corner again or press Enter to close it. Esc cancels."),
  "cut-rectangle": msg("Drag from one corner of the rectangle to the opposite one, or click both. Esc cancels."),
  "cut-circle": msg("Drag from the middle of the circle to its rim, or click both. Esc cancels."),
};

/**
 * The point of a ray as deep in the view as the middle of the parts to cut (of all shown ones when there are none), so
 * that the outline is drawn wherever they are: a ray starts at the camera, in front of all that is drawn.
 */
function atParts(origin: Vec3, n: Vec3): Vec3 {
  const box = groupBox(cutTargets(useClip.getState().cutScope)) ?? groupBox(useStore.getState().parts.filter((p) => p.visible));
  if (!box) return origin;
  const deep = dot(minus(box.min.map((lo, k) => (lo + box.max[k]) / 2) as Vec3, origin), n);
  return origin.map((c, k) => c + deep * n[k]) as Vec3;
}

/** The plane square to the view through the ray under a page point, `u` to the right and `v` down the screen. */
function frameAt(x: number, y: number): Frame | null {
  const [here, right] = [viewport.rayAt(x, y), viewport.rayAt(x + 100, y)];
  const n = here && normalized(here.direction);
  if (!here || !right || !n) return null;
  const across = minus(right.origin, here.origin);
  const u = normalized(minus(across, n.map((c) => c * dot(across, n)) as Vec3));
  if (!u) return null;
  return { at: atParts(here.origin, n), u, v: [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]] };
}

/** Where the ray under a page point meets the outline's plane. */
function pointAt({ at, u, v }: Frame, x: number, y: number): P2 | null {
  const ray = viewport.rayAt(x, y);
  if (!ray) return null;
  const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const along = dot(ray.direction, n);
  if (Math.abs(along) < 1e-6) return null;
  const t = dot(minus(at, ray.origin), n) / along;
  const d = minus(ray.origin.map((c, k) => c + t * ray.direction[k]) as Vec3, at);
  return [dot(d, u), dot(d, v)];
}

/** What a drag or two clicks make: a rectangle's corners, or a circle's round its middle `a` through `b`; null when flat. */
export function shapeOf(tool: OutlineTool, a: P2, b: P2): P2[] | null {
  if (tool === "cut-rectangle") return a[0] === b[0] || a[1] === b[1] ? null : [a, [b[0], a[1]], b, [a[0], b[1]]];
  const r = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (r === 0) return null;
  const from = Math.atan2(b[1] - a[1], b[0] - a[0]);
  return Array.from({ length: CIRCLE_SIDES }, (_, i) => {
    const angle = from + (2 * Math.PI * i) / CIRCLE_SIDES;
    return [a[0] + r * Math.cos(angle), a[1] + r * Math.sin(angle)];
  });
}

function finish(points: P2[]): void {
  useOutline.setState({ points, cursor: null, done: true });
  useUi.getState().setViewTool(null);
}

export function outlineClick(tool: OutlineTool, x: number, y: number): void {
  const s = useOutline.getState();
  const frame = s.frame ?? frameAt(x, y);
  const p = frame && pointAt(frame, x, y);
  if (!frame || !p) return;
  if (tool !== "cut-polygon" && s.points.length > 0) {
    const shape = shapeOf(tool, s.points[0], p);
    if (shape) finish(shape);
    return;
  }
  if (s.points.length > 0) {
    const q = pointAt(frame, x + CLOSE_PX, y);
    const near = q ? Math.hypot(q[0] - p[0], q[1] - p[1]) : 0;
    const from = (c: P2) => Math.hypot(c[0] - p[0], c[1] - p[1]);
    if (s.points.length >= 3 && from(s.points[0]) < near) {
      finish(s.points);
      return;
    }
    // The second click of a double click.
    if (from(s.points[s.points.length - 1]) < near / 5) return;
  }
  useOutline.setState({ frame, points: [...s.points, p], cursor: null });
}

export function outlineMove(x: number, y: number): void {
  const { frame, done } = useOutline.getState();
  if (frame && !done) useOutline.setState({ cursor: pointAt(frame, x, y) });
}

/** Enter closes the polygon. True when there was one to close. */
export function finishPolygon(): boolean {
  if (useUi.getState().viewTool !== "cut-polygon") return false;
  const { points } = useOutline.getState();
  if (points.length >= 3) finish(points);
  else toast(t("Click at least three corners first."));
  return true;
}

/** What the view draws: the outline so far, with the line to the pointer. In world mm. */
export function drawnOutline(tool: string | null, s: OutlineState): { points: Vec3[]; closed: boolean } | null {
  if (!s.frame || s.points.length === 0) return null;
  const { at, u, v } = s.frame;
  let flat = s.points;
  let closed = s.done;
  if (!s.done && s.cursor) {
    const shape = isOutlineTool(tool) && tool !== "cut-polygon" ? shapeOf(tool, s.points[0], s.cursor) : null;
    flat = shape ?? [...s.points, s.cursor];
    closed = shape !== null;
  }
  return { points: flat.map(([a, b]) => at.map((c, k) => c + a * u[k] + b * v[k]) as Vec3), closed };
}
