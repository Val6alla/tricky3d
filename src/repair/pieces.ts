// Show piece: a piece that came loose in a repair (ShapeCheck.loose) is zoomed to and coloured, and the rest of the
// working copy fades so that nothing in front hides it (src/viewport/repairLayer.ts). A second click, another working
// copy or leaving repair mode brings the view back to where it was.
import { viewport } from "../viewport/api";
import { useRepair } from "./store";
import type { ShapeCheck } from "./types";

/** Goes back to the view from before the first piece was shown; null while none is. */
let restore: (() => void) | null = null;

/** Zooms the view to a box, with a margin so a tiny one does not fill it edge to edge. */
export function zoomToBox([lo, hi]: ShapeCheck["loose"][number]["bounds"]): void {
  const pad = Math.max(0.5, ...[0, 1, 2].map((k) => (hi[k] - lo[k]) / 4));
  viewport.zoomToBounds({ min: [lo[0] - pad, lo[1] - pad, lo[2] - pad], max: [hi[0] + pad, hi[1] + pad, hi[2] + pad] });
}

/** Shows loose piece `index` of the working copy's shape check, or hides it when it is the one on show. */
export function togglePiece(index: number): void {
  const { session, shownPiece } = useRepair.getState();
  const piece = session?.shape?.loose[index];
  if (!piece || shownPiece === index) {
    useRepair.setState({ shownPiece: null });
    return;
  }
  restore ??= viewport.holdView();
  useRepair.setState({ shownPiece: index });
  zoomToBox(piece.bounds);
}

useRepair.subscribe((s, prev) => {
  if (s.shownPiece !== null && s.session?.shape !== prev.session?.shape) useRepair.setState({ shownPiece: null });
  else if (s.shownPiece === null && restore) {
    const back = restore;
    restore = null;
    back();
  }
});
