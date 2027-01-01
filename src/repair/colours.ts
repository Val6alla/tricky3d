// View › Show textures: a working copy's colours, one per triangle. They start as the part's (its pictures as one
// colour per triangle, src/texture/paint.ts) and follow the triangles through every action, undo and redo.
import type { MeshData, Part } from "../store";
import { flatColours, hasColours, hexBytes } from "../texture/paint";
import { useRepair } from "./store";
import { msg } from "../texts";

export const NO_REPAIR_COLOURS = msg("The part has no colours or pictures from a file");

/** What src-tauri/src/repair/mod.rs `NEW` marks: a triangle an action made. */
const NEW = 0xffffffff;

const colours = new WeakMap<MeshData, Uint8Array>();

/** r, g, b bytes per triangle; undefined for a working copy whose part has no colours. */
export const coloursOf = (mesh: MeshData | undefined): Uint8Array | undefined => mesh && colours.get(mesh);

/** The colours to draw `mesh` with now: none while Show textures is off. */
export const shownColours = (mesh: MeshData): Uint8Array | undefined => (useRepair.getState().view.textures ? colours.get(mesh) : undefined);

/** The working copy `mesh` of `part`, whose triangles are the part's in order. */
export function startColours(mesh: MeshData, part: Part): void {
  const own = hasColours(part) ? flatColours(part) : undefined;
  if (own) colours.set(mesh, own);
  else colours.delete(mesh);
}

/** `to` was made from `from`: `origin` names the triangle each one comes from (null: the same ones in order). */
export function carryColours(from: MeshData, to: MeshData, origin: Uint32Array | null, partColour: string): void {
  const before = colours.get(from);
  if (!before || to === from) return;
  const count = to.indices.length / 3;
  if (!origin && before.length === 3 * count) {
    colours.set(to, before);
    return;
  }
  const [r, g, b] = hexBytes(partColour);
  const after = new Uint8Array(3 * count);
  for (let t = 0; t < count; t++) {
    const was = (origin ? origin[t] : t) * 3;
    const known = was !== NEW * 3 && was + 2 < before.length;
    after[3 * t] = known ? before[was] : r;
    after[3 * t + 1] = known ? before[was + 1] : g;
    after[3 * t + 2] = known ? before[was + 2] : b;
  }
  colours.set(to, after);
}

/** The colours of `mesh` as fields of the part it becomes, shown or not as `part` has them; none without colours. */
export function lookOf(mesh: MeshData, part: Part | undefined): Pick<Part, "colors" | "showColours"> {
  const colors = coloursOf(mesh);
  return colors ? { colors, ...(part?.showColours === false && { showColours: false }) } : {};
}
