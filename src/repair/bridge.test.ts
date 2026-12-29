import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeshData } from "../store";

const ipc = vi.hoisted(() => ({ fetchOpenEdges: vi.fn(), runRepair: vi.fn() }));
vi.mock("./ipc", async (importOriginal) => ({ ...(await importOriginal<typeof import("./ipc")>()), ...ipc }));
vi.mock("../viewport/api", () => ({ viewport: {}, registerViewport: vi.fn() }));

import { useUi } from "../ui";
import { bridgeEscape, isBridging, NO_OPEN_EDGES, NONE_LEFT, pickBridgeEdge, SAME_EDGE, toggleBridge, useBridge } from "./bridge";
import { undoRepair } from "./session";
import { useRepair } from "./store";
import type { RepairSession, RunResult } from "./types";

const meshOf = (n: number): MeshData => ({ positions: new Float32Array(24), indices: new Uint32Array(n * 3) });
const sessionOn = (mesh: MeshData): RepairSession => ({
  partId: "p", partName: "P", initialMesh: mesh, mesh, selection: new Uint8Array(mesh.indices.length / 3), selectedCount: 0, past: [], future: [],
  status: null, highlights: null, intersecting: null, shape: null, lastRun: null, hiddenTriangles: null,
});
const answer = (input: MeshData, mesh: MeshData, message: string): RunResult => ({
  changed: mesh !== input, mesh, stats: null, edges: null, selection: new Uint32Array(0), selected: false,
  reports: [{ action: "bridge_gap", label: "Bridge a gap", message, warnings: [], resolved: [], changed: mesh !== input, millis: 1 }],
  status: null, highlights: null, intersecting: null, warnings: [],
});
const lastToast = () => useUi.getState().toasts.map((t) => t.message).pop();
const session = () => useRepair.getState().session as RepairSession;
const flush = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("window", { setTimeout: () => 0 });
  ipc.fetchOpenEdges.mockReset().mockResolvedValue(new Uint32Array([1, 2, 4, 7, 5, 6]));
  ipc.runRepair.mockReset();
  useRepair.setState({ session: sessionOn(meshOf(4)), editTool: null, busy: null, autoUpdate: false });
  useUi.setState({ toasts: [], dialog: null });
});

describe("Bridge a gap", () => {
  it("sends the two edges clicked, as one undo step, and stays on for the next strip", async () => {
    await toggleBridge();
    expect(isBridging()).toBe(true);
    const before = session().mesh;
    const after = meshOf(6);
    ipc.runRepair.mockResolvedValueOnce(answer(before, after, "Joined the two edges with 2 triangles."));
    // A click beside every edge picks nothing.
    await pickBridgeEdge(-1);
    expect(useBridge.getState().first).toBe(-1);
    await pickBridgeEdge(0);
    expect(useBridge.getState().first).toBe(0);
    expect(ipc.runRepair).not.toHaveBeenCalled();
    await pickBridgeEdge(1);
    expect(ipc.runRepair.mock.calls[0][1]).toEqual([{ type: "bridge_gap", enabled: true, params: { first: [1, 2], second: [4, 7] } }]);
    expect(lastToast()).toBe("Joined the two edges with 2 triangles.");
    expect(session().mesh).toBe(after);
    expect(session().past).toHaveLength(1);
    // The edges are listed again on the new working copy, with nothing picked.
    await flush();
    expect(ipc.fetchOpenEdges).toHaveBeenLastCalledWith(after);
    expect([isBridging(), useBridge.getState().mesh, useBridge.getState().first]).toEqual([true, after, -1]);
    undoRepair();
    await flush();
    expect(session().mesh).toBe(before);
    expect(useBridge.getState().mesh).toBe(before);
  });

  it("does not start without open edges, and stops when the last are gone", async () => {
    ipc.fetchOpenEdges.mockResolvedValueOnce(new Uint32Array(0));
    await toggleBridge();
    expect([isBridging(), lastToast()]).toEqual([false, NO_OPEN_EDGES]);
    await toggleBridge();
    ipc.fetchOpenEdges.mockResolvedValueOnce(new Uint32Array(0));
    ipc.runRepair.mockResolvedValueOnce(answer(session().mesh, meshOf(5), "Joined the two edges with 1 triangle."));
    await pickBridgeEdge(0);
    await pickBridgeEdge(1);
    await flush();
    expect([isBridging(), lastToast()]).toEqual([false, NONE_LEFT]);
  });

  it("refuses the same edge twice and keeps the first pick when Rust says why two do not join", async () => {
    await toggleBridge();
    await pickBridgeEdge(2);
    await pickBridgeEdge(2);
    expect([lastToast(), ipc.runRepair.mock.calls.length, useBridge.getState().first]).toEqual([SAME_EDGE, 0, 2]);
    ipc.runRepair.mockResolvedValueOnce(answer(session().mesh, session().mesh, "Why not."));
    await pickBridgeEdge(0);
    expect([lastToast(), useBridge.getState().first, session().past.length]).toEqual(["Why not.", 2, 0]);
  });

  it("drops the first pick with Esc, then leaves; leaving repair mode ends it too", async () => {
    await toggleBridge();
    await pickBridgeEdge(1);
    bridgeEscape();
    expect([isBridging(), useBridge.getState().first]).toEqual([true, -1]);
    bridgeEscape();
    expect([isBridging(), useBridge.getState().edges]).toEqual([false, null]);
    await toggleBridge();
    useRepair.setState({ session: null });
    expect([useRepair.getState().editTool, useBridge.getState().edges]).toEqual([null, null]);
  });
});
