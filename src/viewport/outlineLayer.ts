// A free cut's outline (src/shape/outline.ts) and the points clicked for a cut plane (src/cutPreview.ts), drawn over
// everything, with a rim as the corner brackets have, light in the dark theme too, so that they show on every colour.
import { BufferGeometry, Float32BufferAttribute, Group, Points, PointsMaterial, Sphere } from "three";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { useCutPreview } from "../cutPreview";
import { drawnOutline, useOutline } from "../shape/outline";
import type { Vec3 } from "../store";
import { useUi } from "../ui";
import { HALO_WIDTH, LINE_WIDTH, lineOnTop } from "./brackets";
import type { VpTheme } from "./theme";
import type { SceneLayer } from "./util";

const ORDER = 70;
const DOT_PX = 7;
const RIM = "#ffffff";
const RIM_PX = HALO_WIDTH - LINE_WIDTH;

export interface OutlineLayer extends SceneLayer {
  /** The sphere round what is drawn, for the camera's near and far plane; null while nothing is. */
  reach(): Sphere | null;
}

export function createOutlineLayer(theme: VpTheme, requestRender: () => void): OutlineLayer {
  const lines = [lineOnTop(new LineSegmentsGeometry(), HALO_WIDTH, ORDER), lineOnTop(new LineSegmentsGeometry(), LINE_WIDTH, ORDER + 1)];
  const dots = [DOT_PX + RIM_PX, DOT_PX].map((px, i) => {
    const material = new PointsMaterial({ depthTest: false, depthWrite: false, transparent: true, size: px * window.devicePixelRatio, sizeAttenuation: false });
    const points = new Points(new BufferGeometry(), material);
    points.renderOrder = ORDER + 2 + i;
    points.frustumCulled = false;
    points.raycast = () => {};
    return { points, material };
  });
  const group = new Group();
  group.add(...lines.map((l) => l.lines), ...dots.map((d) => d.points));
  let around: Sphere | null = null;

  function sync() {
    const drawn = drawnOutline(useUi.getState().viewTool, useOutline.getState());
    const points = drawn?.points ?? [];
    const sides = points.flatMap((p, i) => (i + 1 < points.length ? [p, points[i + 1]] : drawn?.closed ? [p, points[0]] : []));
    for (const { lines: object } of lines) {
      object.geometry.dispose();
      object.geometry = new LineSegmentsGeometry();
      if (sides.length > 0) object.geometry.setPositions(sides.flat());
      object.visible = sides.length > 0;
    }
    const marks: Vec3[] = [...(useOutline.getState().done ? [] : points), ...useCutPreview.getState().points];
    for (const { points: object } of dots) {
      object.geometry.dispose();
      object.geometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(marks.flat(), 3));
      object.visible = marks.length > 0;
    }
    around = null;
    if (points.length > 0) {
      const all = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(points.flat(), 3));
      all.computeBoundingSphere();
      around = all.boundingSphere;
    }
    requestRender();
  }
  function applyTheme(t: VpTheme) {
    [lines[0], dots[0]].forEach((o) => o.material.color.set(RIM));
    [lines[1], dots[1]].forEach((o) => o.material.color.set(t.cutCurrent));
  }
  const stops = [
    useOutline.subscribe(sync),
    useCutPreview.subscribe((s, prev) => {
      if (s.points !== prev.points) sync();
    }),
  ];
  applyTheme(theme);
  sync();
  return {
    group,
    applyTheme,
    reach: () => around,
    dispose() {
      stops.forEach((stop) => stop());
      for (const { lines: object, material } of lines) {
        object.geometry.dispose();
        material.dispose();
      }
      for (const { points: object, material } of dots) {
        object.geometry.dispose();
        material.dispose();
      }
    },
  };
}
