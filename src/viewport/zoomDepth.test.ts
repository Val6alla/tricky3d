import { Mesh, OrthographicCamera, PerspectiveCamera } from "three";
import { describe, expect, it, vi } from "vitest";
import { zoomDepth } from "./zoomDepth";

const front = new Mesh();
const surface = new Mesh();
const bounds: [[number, number, number], [number, number, number]] = [[-1, -1, -21], [1, 1, -19]];

describe("the depth wheel and pinch zoom go towards", () => {
  for (const camera of [new PerspectiveCamera(), new OrthographicCamera()]) {
    it(`is the piece on show, not the faded surface in front of it (${camera.type})`, () => {
      // The faded surface is 5 mm away, the piece 19 mm.
      const read = vi.fn((targets: Mesh[]) => (targets.includes(front) ? 5 : 19));
      expect(zoomDepth(camera, { surface, bounds }, () => [front], read)).toBe(19);
      expect(read).toHaveBeenCalledTimes(1);
      expect(zoomDepth(camera, null, () => [front], read)).toBe(5);
    });

    it(`is the piece's own depth beside it too (${camera.type})`, () => {
      const read = (targets: Mesh[]) => (targets.includes(front) ? 5 : null);
      expect(zoomDepth(camera, { surface, bounds }, () => [front], read)).toBeCloseTo(20, 9);
      expect(zoomDepth(camera, { surface, bounds: [[0, 0, 5], [1, 1, 6]] }, () => [front], read)).toBeNull();
    });
  }
});
