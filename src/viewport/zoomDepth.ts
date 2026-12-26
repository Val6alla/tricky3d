// The depth wheel and pinch zoom go towards: the surface under the cursor, or, while a loose piece is on show, the
// piece, whatever faded surface stands in front of it.
import { Vector3, type Mesh } from "three";
import type { LoosePiece } from "../repair/types";
import type { ViewCamera } from "./cameras";

/** The piece on show: what draws it, and its box in the scene. */
export interface ShownPiece {
  surface: Mesh;
  bounds: LoosePiece["bounds"];
}

/** `read`: the depth of the nearest of some surfaces under the cursor. Beside the piece, the depth of its middle. */
export function zoomDepth(camera: ViewCamera, piece: ShownPiece | null, others: () => Mesh[], read: (targets: Mesh[]) => number | null): number | null {
  if (!piece) return read(others());
  const depth = read([piece.surface]);
  if (depth !== null) return depth;
  const [lo, hi] = piece.bounds;
  const middle = new Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
  const ahead = middle.sub(camera.position).dot(camera.getWorldDirection(new Vector3()));
  // Behind the camera there is nothing to zoom towards.
  return ahead > 0 ? ahead : null;
}
