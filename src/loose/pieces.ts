// The loose pieces of a part outside repair mode (its "Loose pieces" rows in the parts tree): finding them again after
// every edit, showing one (zoomed to, coloured, the rest faded), opening it in repair mode, removing and dismissing it.
import { isTauri } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useBoolean } from "../boolean/store";
import { useHollow } from "../hollow/session";
import { nextJob } from "../jobs";
import { useLabel } from "../label/store";
import { useLibrary } from "../library/store";
import { useMeasure } from "../measure/store";
import { useModify } from "../modify/session";
import { isStale, runMeshOperation, staleMessage } from "../ops/meshOps";
import { findPieces, runRepair } from "../repair/ipc";
import { togglePiece, zoomToBox } from "../repair/pieces";
import { shellRegion } from "../repair/selection";
import { CLOSE_REPAIR_FIRST, enterRepair, isRepairing } from "../repair/session";
import { useRepair } from "../repair/store";
import type { LoosePiece } from "../repair/types";
import { useStore, type Part } from "../store";
import { toast, useUi } from "../ui";
import { viewport } from "../viewport/api";
import { NONE, placedPiece, settledPieces, settlePieces, type LooseEntry } from "./carry";

interface LooseState {
  /** Bumped when pieces were found, or found to be gone: the parts tree and the view look again. */
  version: number;
  shown: { partId: string; piece: LoosePiece } | null;
}

export const useLoose = create<LooseState>(() => ({ version: 0, shown: null }));

const parts = () => useStore.getState().parts;

/** The loose pieces of a part that are in its mesh now; none while they are still being looked for. */
export const loosePieces = (part: Part): readonly LoosePiece[] => settledPieces(part) ?? NONE;

/** The piece on show with its part, or null (also when an edit or an undo took it away). */
export function shownLoose(): { part: Part; piece: LoosePiece } | null {
  const shown = useLoose.getState().shown;
  const part = shown && parts().find((p) => p.id === shown.partId);
  return shown && part && loosePieces(part).includes(shown.piece) ? { part, piece: shown.piece } : null;
}

/** Goes back to the view from before the first piece was shown; null while none is. */
let restore: (() => void) | null = null;

export function hideLoose(): void {
  if (useLoose.getState().shown) useLoose.setState({ shown: null });
  const back = restore;
  restore = null;
  back?.();
}

/** Zooms to piece `index` of a part, colours it and fades the rest; again for the one on show goes back. */
export function toggleLoose(partId: string, index: number): void {
  const part = parts().find((p) => p.id === partId);
  const piece = part && loosePieces(part)[index];
  if (!part || !piece || useLoose.getState().shown?.piece === piece) {
    hideLoose();
    return;
  }
  if (isRepairing()) {
    toast(CLOSE_REPAIR_FIRST);
    return;
  }
  restore ??= viewport.holdView();
  if (!part.visible) useStore.getState().setPartsVisible([partId], true);
  useLoose.setState({ shown: { partId, piece } });
  zoomToBox(placedPiece(piece, part.matrix).bounds);
}

/** Opens repair mode on the part with the piece on show. */
export function repairLoose(partId: string, index: number): void {
  enterRepair(partId);
  if (useRepair.getState().session?.partId === partId) togglePiece(index);
}

function setEntries(partId: string, change: (list: readonly LoosePiece[]) => readonly LoosePiece[], label: string) {
  const part = parts().find((p) => p.id === partId);
  if (!part) return;
  const list = change(loosePieces(part));
  // They were just in the mesh, so nothing has to look for them again.
  settlePieces(list, part.mesh, list);
  useStore.getState().setLoose(new Map([[partId, list]]), label);
}

/** Takes the row off the part; the piece stays. */
export function dismissLoose(partId: string, index: number): void {
  setEntries(partId, (list) => list.filter((_, i) => i !== index), "Dismiss loose piece");
}

export const LOCKED = "The part is locked. Unlock it to change it.";

/** Takes the piece out of the part's mesh as one undo step; the rest stays triangle for triangle. */
export async function removeLoose(partId: string, index: number): Promise<void> {
  const { generation } = useStore.getState();
  const part = parts().find((p) => p.id === partId);
  const piece = part && loosePieces(part)[index];
  if (!part || !piece) return;
  if (isRepairing()) return toast(CLOSE_REPAIR_FIRST);
  if (part.locked) return toast(LOCKED);
  await runMeshOperation("Remove loose piece", "Could not remove the piece.", async () => {
    const run = await runRepair(part.mesh, [{ type: "remove_selected_triangles", enabled: true, params: {} }], {
      job: nextJob(),
      label: "Remove loose piece",
      selection: shellRegion(part.mesh, piece.triangle),
      withStatus: false,
    });
    if (!run.changed) return;
    if (isStale([part], generation, useStore.getState())) return toast(staleMessage("Remove loose piece"), "warn");
    const { name, matrix, color, visible, transparent, locked, packing, source } = part;
    useStore.getState().replaceParts([{ remove: [part.id], add: [{ name, mesh: run.mesh, matrix, color, visible, transparent, locked, packing, source }] }], "Remove loose piece");
  });
}

/** Runs `act` on the piece whose row was right-clicked. */
export function onLooseRow(act: (partId: string, index: number) => unknown): () => void {
  return () => {
    const row = useUi.getState().contextMenu?.loose;
    if (row) void act(row.partId, row.index);
  };
}

// ---------------------------------------------------------------------------------------------
// Looking for them

const failed = new WeakSet<readonly LooseEntry[]>();
const unsettled = () => parts().find((p) => p.loose && settledPieces(p) === null && !failed.has(p.loose));

/** Looks for the pieces of every part whose mesh is new to them, one part at a time in Rust. */
export async function settleAll(): Promise<void> {
  for (let part = unsettled(); part?.loose; part = unsettled()) {
    const { mesh, loose } = part;
    try {
      const pieces = (await findPieces(mesh, loose)).filter((p): p is LoosePiece => p !== null);
      settlePieces(loose, mesh, pieces);
    } catch (err) {
      // Not known to be there: no row, rather than one that points at the wrong place.
      failed.add(loose);
      console.error("find_pieces failed", err);
    }
    useLoose.setState((s) => ({ version: s.version + 1 }));
  }
}

/** Keeps the pieces up to date with the parts, and stops showing one when it goes or a mode opens. Returns the stop. */
export function startLoosePieces(): () => void {
  let running = false;
  const pump = async () => {
    if (running || !isTauri()) return;
    running = true;
    await settleAll();
    running = false;
  };
  const check = () => {
    if (useLoose.getState().shown && !shownLoose()) hideLoose();
  };
  const onMode = (s: { session: unknown }) => {
    if (s.session !== null) hideLoose();
  };
  const stops = [
    useStore.subscribe((s, prev) => {
      if (s.parts === prev.parts) return;
      check();
      void pump();
    }),
    useLoose.subscribe(check),
    ...[useRepair, useBoolean, useMeasure, useLabel, useLibrary, useHollow, useModify].map((mode) => (mode.subscribe as (f: typeof onMode) => () => void)(onMode)),
  ];
  void pump();
  return () => stops.forEach((stop) => stop());
}
