// The open edges near the pointer, for Bridge a gap: each edge as the camera draws it, and its distance from the
// pointer in pixels. Pure: no store or DOM; the caller leaves out the ones hidden behind the part.
import type { MeshData, Vec3 } from "../store";

/** An edge near the pointer: its place in the list, how far off it is (px), and its point nearest the pointer. */
export interface NearEdge {
  edge: number;
  distance: number;
  at: Vec3;
}

/** Nearer to the camera's plane than this (clip w) an end is cut off, so nothing behind the camera is picked. */
const NEAR_W = 1e-6;

/**
 * The edges (vertex pairs of `mesh`) at most `radius` px from (x, y) in a view of `width` × `height` px, the nearest
 * first. `matrix` takes world space to clip space (column-major, as three.js keeps it).
 */
export function edgesNear(
  mesh: MeshData,
  edges: Uint32Array,
  matrix: ArrayLike<number>,
  view: { width: number; height: number },
  x: number,
  y: number,
  radius: number,
): NearEdge[] {
  const p = mesh.positions;
  const m = matrix;
  const out: NearEdge[] = [];
  for (let i = 0; i * 2 + 1 < edges.length; i++) {
    const a = edges[i * 2] * 3;
    const b = edges[i * 2 + 1] * 3;
    let ax = m[0] * p[a] + m[4] * p[a + 1] + m[8] * p[a + 2] + m[12];
    let ay = m[1] * p[a] + m[5] * p[a + 1] + m[9] * p[a + 2] + m[13];
    let aw = m[3] * p[a] + m[7] * p[a + 1] + m[11] * p[a + 2] + m[15];
    let bx = m[0] * p[b] + m[4] * p[b + 1] + m[8] * p[b + 2] + m[12];
    let by = m[1] * p[b] + m[5] * p[b + 1] + m[9] * p[b + 2] + m[13];
    let bw = m[3] * p[b] + m[7] * p[b + 1] + m[11] * p[b + 2] + m[15];
    if (aw < NEAR_W && bw < NEAR_W) continue;
    // The part of the edge in front of the camera, from t0 to t1 along it.
    let t0 = 0;
    let t1 = 1;
    if (aw < NEAR_W) {
      t0 = (NEAR_W - aw) / (bw - aw);
      ax += (bx - ax) * t0;
      ay += (by - ay) * t0;
      aw = NEAR_W;
    } else if (bw < NEAR_W) {
      t1 = (NEAR_W - aw) / (bw - aw);
      bx = ax + (bx - ax) * t1;
      by = ay + (by - ay) * t1;
      bw = NEAR_W;
    }
    const sx = ((ax / aw + 1) / 2) * view.width - x;
    const sy = ((1 - ay / aw) / 2) * view.height - y;
    const dx = ((bx / bw + 1) / 2) * view.width - x - sx;
    const dy = ((1 - by / bw) / 2) * view.height - y - sy;
    const long = dx * dx + dy * dy;
    const s = long > 0 ? Math.min(1, Math.max(0, -(sx * dx + sy * dy) / long)) : 0;
    const distance = Math.hypot(sx + dx * s, sy + dy * s);
    if (!(distance <= radius)) continue;
    // Halfway on the screen is not halfway along an edge that runs away from the camera.
    const along = t0 + (t1 - t0) * ((s * aw) / (bw + s * (aw - bw)));
    out.push({
      edge: i,
      distance,
      at: [p[a] + (p[b] - p[a]) * along, p[a + 1] + (p[b + 1] - p[a + 1]) * along, p[a + 2] + (p[b + 2] - p[a + 2]) * along],
    });
  }
  return out.sort((c, d) => c.distance - d.distance || c.edge - d.edge);
}
