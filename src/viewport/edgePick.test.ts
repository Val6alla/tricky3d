import { Matrix4, OrthographicCamera, PerspectiveCamera, Vector3, type Camera } from "three";
import { describe, expect, it } from "vitest";
import type { MeshData } from "../store";
import { edgesNear } from "./edgePick";

const VIEW = { width: 800, height: 600 };

const matrixOf = (camera: Camera) => {
  camera.updateMatrixWorld();
  return new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
};
const screen = (camera: Camera, at: number[]) => {
  camera.updateMatrixWorld();
  const p = new Vector3(...at).project(camera);
  return [((p.x + 1) / 2) * VIEW.width, ((1 - p.y) / 2) * VIEW.height] as const;
};
const mesh = (points: number[][]): MeshData => ({ positions: new Float32Array(points.flat()), indices: new Uint32Array(0) });

describe("edgesNear", () => {
  const perspective = new PerspectiveCamera(45, VIEW.width / VIEW.height, 0.1, 1000);
  perspective.position.set(5, -60, 30);
  perspective.up.set(0, 0, 1);
  perspective.lookAt(5, 0, 0);
  const flat = new OrthographicCamera(-40, 40, 30, -30, 0.1, 1000);
  flat.position.set(5, -60, 30);
  flat.up.set(0, 0, 1);
  flat.lookAt(5, 0, 0);

  it("finds the edge under the pointer and the point on it, in both projections", () => {
    // Two edges 2 mm apart, one running away from the camera and one across.
    const m = mesh([[0, 0, 0], [0, 40, 0], [2, 0, 0], [2, 40, 0]]);
    const edges = new Uint32Array([0, 1, 2, 3]);
    for (const camera of [perspective, flat]) {
      const [x, y] = screen(camera, [2, 30, 0]);
      const [hit] = edgesNear(m, edges, matrixOf(camera), VIEW, x, y, 10);
      expect(hit.edge).toBe(1);
      expect(hit.distance).toBeLessThan(0.01);
      expect(hit.at[1]).toBeCloseTo(30, 2);
    }
  });

  it("lists the nearest first, and none beyond the radius or behind the camera", () => {
    const m = mesh([[0, 0, 0], [0, 10, 0], [2, 0, 0], [2, 10, 0], [0, -100, 60], [2, -100, 60]]);
    const matrix = matrixOf(perspective);
    const [x, y] = screen(perspective, [0.5, 5, 0]);
    expect(edgesNear(m, new Uint32Array([2, 3, 0, 1]), matrix, VIEW, x, y, 50).map((h) => h.edge)).toEqual([1, 0]);
    expect(edgesNear(m, new Uint32Array([2, 3, 0, 1]), matrix, VIEW, x + 300, y, 10)).toEqual([]);
    expect(edgesNear(m, new Uint32Array([4, 5]), matrix, VIEW, 400, 300, 1e6)).toEqual([]);
    // One end behind the camera: the part in front still counts.
    const [u, v] = screen(perspective, [2, 0, 0]);
    expect(edgesNear(m, new Uint32Array([2, 5]), matrix, VIEW, u, v, 5)).toHaveLength(1);
  });
});
