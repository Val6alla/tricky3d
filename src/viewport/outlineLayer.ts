// A free cut's outline (src/shape/outline.ts) and the points clicked for a cut plane (src/cutPreview.ts), drawn over
// everything.
import { BufferGeometry, Float32BufferAttribute, Group, LineSegments, LineBasicMaterial, Points, PointsMaterial } from "three";
import { useCutPreview } from "../cutPreview";
import { drawnOutline, useOutline } from "../shape/outline";
import type { Vec3 } from "../store";
import { useUi } from "../ui";
import type { VpTheme } from "./theme";
import type { SceneLayer } from "./util";

const ORDER = 70;
const DOT_PX = 7;

export function createOutlineLayer(theme: VpTheme, requestRender: () => void): SceneLayer {
  const over = { depthTest: false, depthWrite: false, transparent: true } as const;
  const line = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ ...over, color: theme.cutCurrent }));
  const dots = new Points(new BufferGeometry(), new PointsMaterial({ ...over, color: theme.cutCurrent, size: DOT_PX * window.devicePixelRatio, sizeAttenuation: false }));
  const group = new Group();
  for (const object of [line, dots]) {
    object.renderOrder = ORDER;
    object.frustumCulled = false;
    object.raycast = () => {};
    group.add(object);
  }
  const put = (object: LineSegments | Points, points: readonly Vec3[]) => {
    object.geometry.dispose();
    object.geometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(points.flat(), 3));
    object.visible = points.length > 0;
  };
  function sync() {
    const drawn = drawnOutline(useUi.getState().viewTool, useOutline.getState());
    const points = drawn?.points ?? [];
    const sides = points.flatMap((p, i) => (i + 1 < points.length ? [p, points[i + 1]] : drawn?.closed ? [p, points[0]] : []));
    put(line, sides);
    put(dots, [...(useOutline.getState().done ? [] : points), ...useCutPreview.getState().points]);
    requestRender();
  }
  const stops = [
    useOutline.subscribe(sync),
    useCutPreview.subscribe((s, prev) => {
      if (s.points !== prev.points) sync();
    }),
  ];
  sync();
  return {
    group,
    applyTheme(t) {
      line.material.color.set(t.cutCurrent);
      dots.material.color.set(t.cutCurrent);
    },
    dispose() {
      stops.forEach((stop) => stop());
      for (const object of [line, dots]) {
        object.geometry.dispose();
        object.material.dispose();
      }
    },
  };
}
