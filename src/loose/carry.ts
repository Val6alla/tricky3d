// Loose pieces on parts: how a part's list (Part.loose) moves on to the parts an edit makes of it, and what each entry
// is in the part's mesh as it is now. An entry says where the piece was last seen; Rust finds it in a mesh
// (src/loose/pieces.ts), and only pieces it found there are ever shown.
import { Matrix4 } from "three";
import { boundsOf, IDENTITY, makeBox, translation } from "../mesh";
import { multiply } from "../matrix";
import type { LoosePiece } from "../repair/types";
import type { MeshData, Part, Vec3 } from "../store";

/** A piece as a part keeps it. */
export interface LooseEntry extends LoosePiece {
  /** Where the part's coordinates stand in the ones `bounds` and `volume` are in; absent when they are the part's own. */
  frame?: readonly number[];
}

/** What each list was found to be, for the mesh it was looked for in. Lists are never changed, so they can be keys. */
const found = new WeakMap<readonly LooseEntry[], { mesh: MeshData; pieces: readonly LoosePiece[] }>();

/** The pieces of `part` that are in its mesh, in its own coordinates; null while they have not been looked for yet. */
export function settledPieces(part: Pick<Part, "mesh" | "loose">): readonly LoosePiece[] | null {
  if (!part.loose || part.loose.length === 0) return part.loose ?? NONE;
  const known = found.get(part.loose);
  return known?.mesh === part.mesh ? known.pieces : null;
}

export const NONE: readonly LoosePiece[] = [];

export function settlePieces(list: readonly LooseEntry[], mesh: MeshData, pieces: readonly LoosePiece[]): void {
  found.set(list, { mesh, pieces });
}

const same = (a: LoosePiece, b: LoosePiece) => a.volume === b.volume && a.bounds.every((c, i) => c.every((v, k) => v === b.bounds[i][k]));

/** The entries a new part standing at `matrix` gets: its own (`fresh`), and those of the parts it was made from. */
export function carriedLoose(from: readonly Part[], matrix: readonly number[], fresh: readonly LooseEntry[] = []): readonly LooseEntry[] {
  const out: LooseEntry[] = [...fresh];
  for (const part of from) {
    const list = settledPieces(part) ?? part.loose ?? [];
    if (list.length === 0) continue;
    // New part's coordinates, to the scene, to the old part's.
    const step = new Matrix4().fromArray([...part.matrix]).invert().multiply(new Matrix4().fromArray([...matrix]));
    for (const { frame, ...piece } of list as readonly LooseEntry[]) {
      const at = frame ? multiply(frame, step.elements) : step.elements;
      out.push(at.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-9) ? piece : { ...piece, frame: [...at] });
    }
  }
  return out.filter((e, i) => !out.slice(0, i).some((x) => !x.frame && !e.frame && same(x, e)));
}

/** How much `matrix` stretches each axis, and volumes. */
function scales(m: readonly number[]): { axes: Vec3; volume: number } {
  const axes = [0, 4, 8].map((c) => Math.hypot(m[c], m[c + 1], m[c + 2])) as Vec3;
  return { axes, volume: Math.abs(new Matrix4().fromArray([...m]).determinant()) };
}

/** A piece where `matrix` puts it in the scene: its box there, and its volume. */
export function placedPiece<T extends LoosePiece>(piece: T, matrix: readonly number[]): T {
  const [lo, hi] = piece.bounds;
  const middle = lo.map((v, k) => (v + hi[k]) / 2) as Vec3;
  const box = boundsOf(makeBox(hi.map((v, k) => v - lo[k]) as Vec3), multiply(matrix, translation(...middle)));
  return { ...piece, bounds: box ? [box.min, box.max] : piece.bounds, volume: piece.volume * scales(matrix).volume };
}

/** "3.00 × 4.00 × 20.00 mm, 240.00 mm³"; with the part's `matrix`, its size along the part's own axes as scaled. */
export function pieceText({ volume, bounds: [lo, hi] }: LoosePiece, matrix: readonly number[] = IDENTITY): string {
  const { axes, volume: grown } = scales(matrix);
  return `${[0, 1, 2].map((k) => ((hi[k] - lo[k]) * axes[k]).toFixed(2)).join(" × ")} mm, ${(volume * grown).toFixed(2)} mm³`;
}
