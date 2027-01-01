// Bridge a gap (the repair right-click menu): the working copy's open edges light up, one click picks the first edge and
// a second the one across the gap, and Rust joins them with a strip (the bridge_gap action,
// src-tauri/src/repair/bridge.rs, which also says why two edges cannot be joined). Each strip is one inner undo step,
// and the tool stays on for the next. Which edge is under the pointer is the viewport's to find
// (src/viewport/edgePick.ts); this file keeps the list, the pick and the hover.
import { create } from "zustand";
import { browserOnly, errorMessage } from "../io/files";
import type { MeshData } from "../store";
import { toast } from "../ui";
import { fetchOpenEdges } from "./ipc";
import { WAIT_MESSAGE } from "../ops/meshOps";
import { runTool } from "./session";
import { useRepair } from "./store";
import { msg, t } from "../texts";

export const NO_OPEN_EDGES = msg("This part has no open edges, so there is no gap to bridge.");
export const NONE_LEFT = msg("No open edges are left, so there is nothing more to bridge.");
export const SAME_EDGE = msg("That is the edge you picked first. Click another one, or press Esc to drop it.");

export interface BridgeState {
  /** The working copy the edges belong to, and its open edges as vertex pairs; null while they are being listed. */
  mesh: MeshData | null;
  edges: Uint32Array | null;
  /** The edge picked first and the one under the pointer, as places in `edges`; -1 for none. */
  first: number;
  hover: number;
}

const IDLE: BridgeState = { mesh: null, edges: null, first: -1, hover: -1 };

export const useBridge = create<BridgeState>()(() => IDLE);

/** Bumped by every list asked for and by leaving the tool: an answer for an older one is dropped. */
let asked = 0;
let watching = false;

const repair = () => useRepair.getState();

/** True while Bridge a gap is on. */
export function isBridging(): boolean {
  return repair().session !== null && repair().editTool === "bridge";
}

/** The tool ends with repair mode, and lists the edges again when the working copy changes. Subscribes once. */
function watchSession() {
  if (watching) return;
  watching = true;
  useRepair.subscribe((r, prev) => {
    if (!r.session && r.editTool === "bridge") {
      useRepair.setState({ editTool: null });
      return;
    }
    if (r.editTool !== "bridge") {
      if (prev.editTool !== "bridge") return;
      asked++;
      useBridge.setState(IDLE);
    } else if (r.session?.mesh !== prev.session?.mesh) {
      useBridge.setState(IDLE);
      void list(NONE_LEFT);
    }
  });
}

/** Lists the open edges of the working copy as it is. False, with a message and the tool off, when there are none. */
async function list(none: string): Promise<boolean> {
  const mesh = repair().session?.mesh;
  if (!mesh) return false;
  const seq = ++asked;
  try {
    const edges = await fetchOpenEdges(mesh);
    if (seq !== asked || repair().session?.mesh !== mesh) return false;
    if (edges.length > 0) {
      useBridge.setState({ mesh, edges, first: -1, hover: -1 });
      return true;
    }
    toast(none);
  } catch (err) {
    if (seq !== asked) return false;
    toast(errorMessage(err, t("Could not list the open edges")), "error");
  }
  if (isBridging()) repair().setEditTool(null);
  return false;
}

/** Turns the tool on for the open repair session, unless the part has no open edges; a second call turns it off. */
export async function toggleBridge(): Promise<void> {
  if (!repair().session) return;
  if (isBridging()) {
    repair().setEditTool(null);
    return;
  }
  if (repair().busy) {
    toast(WAIT_MESSAGE);
    return;
  }
  if (browserOnly(t("Bridge a gap"))) return;
  watchSession();
  if (await list(NO_OPEN_EDGES)) repair().setEditTool("bridge");
}

/** The pointer is over open edge `edge` (-1: none). */
export function hoverBridgeEdge(edge: number): void {
  if (useBridge.getState().hover !== edge) useBridge.setState({ hover: edge });
}

const pair = (edges: Uint32Array, i: number): [number, number] => [edges[i * 2], edges[i * 2 + 1]];

/**
 * A click on open edge `edge` (-1: beside every edge, which does nothing). The first pick stays when Rust says the two
 * cannot be joined, so another second edge can be tried.
 */
export async function pickBridgeEdge(edge: number): Promise<void> {
  const { edges, first } = useBridge.getState();
  if (!isBridging() || repair().busy || !edges || edge < 0) return;
  if (first < 0) {
    useBridge.setState({ first: edge });
    return;
  }
  if (edge === first) {
    toast(SAME_EDGE);
    return;
  }
  await runTool("bridge_gap", { first: pair(edges, first), second: pair(edges, edge) }, { withStatus: false, announce: true });
}

/** Esc: drops the first pick, or with none picked leaves the tool. */
export function bridgeEscape(): void {
  if (useBridge.getState().first >= 0) useBridge.setState({ first: -1 });
  else repair().setEditTool(null);
}
