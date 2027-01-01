// The plane the open Cut dialog would cut with, drawn by the viewport as a translucent quad
// (viewport/planePreview.ts), and the plane picked on the parts for it. View state only: not undoable, not saved.
import { create } from "zustand";
import type { Bounds } from "./mesh";
import { normalized } from "./clip";
import type { CutPlane } from "./ops/types";
import type { Vec3 } from "./store";
import { toast, useUi } from "./ui";
import { t } from "./texts";

export interface CutPreviewState {
  /** Null while no Cut dialog is open or its fields do not give a plane yet. */
  plane: CutPlane | null;
  /**
   * World box the quad is centred on and sized to: the parts the cut acts on, else the scene. Kept here
   * rather than worked out by the viewport so the quad covers exactly the box the dialog's default
   * position came from.
   */
  box: Bounds | null;
  /** The plane picked on the parts (three points, or a face), and the points clicked for it so far. */
  picked: CutPlane | null;
  points: readonly Vec3[];
  /** Shows the quad for `plane` across `box`; null for either hides it. */
  setPlane(plane: CutPlane | null, box?: Bounds | null): void;
}

export const useCutPreview = create<CutPreviewState>()((set) => ({
  plane: null,
  box: null,
  picked: null,
  points: [],
  setPlane(plane, box = null) {
    set(plane && box ? { plane, box } : { plane: null, box: null });
  },
}));

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The plane through three points, its normal towards the +side of the axis it leans to most; null when in one line. */
export function planeThrough([a, b, c]: readonly Vec3[]): CutPlane | null {
  const p = b.map((v, k) => v - a[k]);
  const q = c.map((v, k) => v - a[k]);
  const cross: Vec3 = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  // Nearly in one line: the plane would hang on the last digits of the clicks.
  if (Math.hypot(...cross) < 1e-3 * Math.hypot(p[0], p[1], p[2]) * Math.hypot(q[0], q[1], q[2])) return null;
  const n = normalized(cross);
  if (!n) return null;
  const most = [0, 1, 2].reduce((m, k) => (Math.abs(n[k]) > Math.abs(n[m]) + 1e-9 ? k : m), 0);
  const normal = n.map((v) => (v === 0 ? 0 : n[most] < 0 ? -v : v)) as Vec3;
  return { normal, offset: dot(normal, a) };
}

/** Starts picking the plane on the parts; again stops. */
export function pickCutPlane(how: "cut-points" | "cut-face"): void {
  const { viewTool, setViewTool } = useUi.getState();
  useCutPreview.setState({ points: [] });
  setViewTool(viewTool === how ? null : how);
}

/** A click on a part while the plane is picked: a face gives it at once, points after the third. */
export function cutPlaneClick(how: "cut-points" | "cut-face", hit: { point: Vec3; normal: Vec3 }): void {
  const done = (picked: CutPlane) => {
    useCutPreview.setState({ picked, points: [] });
    useUi.getState().setViewTool(null);
  };
  if (how === "cut-face") {
    // Into the part, so the distance typed for it goes inwards.
    const normal = hit.normal.map((v) => (v === 0 ? 0 : -v)) as Vec3;
    done({ normal, offset: dot(normal, hit.point) });
    return;
  }
  const points = [...useCutPreview.getState().points, hit.point];
  if (points.length < 3) {
    useCutPreview.setState({ points });
    return;
  }
  const plane = planeThrough(points);
  if (plane) done(plane);
  else {
    useCutPreview.setState({ points: [] });
    toast(t("The three points lie in one line. Click three points that make a triangle."), "warn");
  }
}
