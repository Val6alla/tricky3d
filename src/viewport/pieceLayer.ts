// A loose piece on show outside repair mode (src/loose/pieces.ts): drawn in its own colour last, over a cleared depth
// buffer, so whatever stands in front leaves it in sight. The parts layer fades everything else (PartsLook.dimOthers).
import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial, type Plane } from "three";
import { shellRegion } from "../repair/selection";
import type { LoosePiece } from "../repair/types";
import type { Part } from "../store";
import type { SceneLayer } from "./util";
import type { PartsLayer } from "./parts";
import { trianglesOf } from "./repairLayer";
import type { VpTheme } from "./theme";

/** After the faded parts. */
const PIECE_ORDER = 60;

export interface PieceLayer extends SceneLayer {
  /** The piece's surface, for the depth under the cursor. */
  surface: Mesh;
  sync(view: { part: Part; piece: LoosePiece } | null): void;
}

export function createPieceLayer(theme: VpTheme, parts: PartsLayer): PieceLayer {
  const group = new Group();
  group.visible = false;
  const material = new MeshStandardMaterial({ side: DoubleSide, flatShading: true, roughness: 0.8, metalness: 0, transparent: true, color: theme.cutPoint });
  const surface = new Mesh(new BufferGeometry(), material);
  surface.name = "loose piece";
  surface.matrixAutoUpdate = false;
  surface.renderOrder = PIECE_ORDER;
  surface.onBeforeRender = (renderer) => renderer.clearDepth();
  surface.raycast = () => {};
  group.add(surface);
  const unwatch = parts.watchClipping((planes: Plane[]) => {
    material.clippingPlanes = planes;
  });
  let drawn: { mesh: Part["mesh"]; piece: LoosePiece } | null = null;

  return {
    group,
    surface,
    applyTheme(t) {
      material.color.set(t.cutPoint);
    },
    sync(view) {
      group.visible = view !== null;
      if (!view) return;
      const { part, piece } = view;
      surface.matrix.fromArray(part.matrix);
      surface.matrixWorldNeedsUpdate = true;
      if (drawn?.mesh === part.mesh && drawn.piece === piece) return;
      drawn = { mesh: part.mesh, piece };
      surface.geometry.dispose();
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(part.mesh.positions, 3));
      geometry.setIndex(new BufferAttribute(trianglesOf(part.mesh.indices, shellRegion(part.mesh, piece.triangle)), 1));
      surface.geometry = geometry;
    },
    dispose() {
      unwatch();
      surface.geometry.dispose();
      material.dispose();
    },
  };
}
