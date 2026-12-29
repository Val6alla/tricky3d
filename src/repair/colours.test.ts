import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBox, translation } from "../mesh";
import { useStore, type MeshData } from "../store";
import type { RunResult } from "./types";

const ipc = vi.hoisted(() => ({ CANCELLED: "cancelled", runRepair: vi.fn(), cancelRepair: vi.fn(), checkMeshes: vi.fn(), findPieces: vi.fn() }));
vi.mock("./ipc", () => ipc);
vi.mock("./scripts", () => ({ loadScripts: async () => true, actionSpec: () => undefined, enabledSteps: () => [], scriptProblems: () => [], scriptById: () => ({ name: "Default repair", actions: [] }) }));

import { projectOut, projectPart } from "../io/files";
import { NO_PICTURE, setDecoded, type Paint } from "../texture/paint";
import { coloursOf, shownColours } from "./colours";
import { batchRepair } from "./home";
import { applyRepair, applyToolResult, enterRepair, extractSelection, redoRepair, runAction, undoRepair } from "./session";
import { DEFAULT_VIEW, useRepair } from "./store";

const session = () => useRepair.getState().session!;
/** Triangle t in the colour (t, 0, 100). */
const own = () => new Uint8Array(36).map((_, i) => [Math.floor(i / 3), 0, 100][i % 3]);
const reds = (mesh: MeshData) => [...(coloursOf(mesh) ?? [])].filter((_, i) => i % 3 === 0);
const result = (mesh: MeshData, over: Partial<RunResult>): RunResult => ({
  changed: true, mesh, stats: null, edges: null, selection: new Uint32Array(0), selected: false, reports: [], status: null, highlights: null, intersecting: null, warnings: [], ...over,
});

async function enter(fields: { colors?: Uint8Array; paint?: Paint; showColours?: boolean }) {
  const [id] = useStore.getState().addParts([{ name: "Hull", mesh: makeBox([10, 10, 10]), matrix: translation(5, 0, 0), color: "#ff8000", ...fields }]);
  ipc.runRepair.mockImplementationOnce(async (mesh: MeshData) => result(mesh, { changed: false }));
  enterRepair(id);
  await vi.waitFor(() => expect(useRepair.getState().busy).toBeNull());
}

beforeEach(() => {
  vi.stubGlobal("window", { setTimeout: () => 0 });
  vi.stubGlobal("isTauri", true);
  ipc.runRepair.mockReset();
  ipc.cancelRepair.mockResolvedValue(undefined);
  useRepair.setState({ session: null, busy: null, autoUpdate: false, view: DEFAULT_VIEW });
  useStore.getState().newProject();
});

describe("Show textures in repair", () => {
  it("is on or off as the part was, and off for a part without colours", async () => {
    await enter({ colors: own() });
    expect(useRepair.getState().view.textures).toBe(true);
    expect([...shownColours(session().mesh)!]).toEqual([...own()]);
    useRepair.setState({ session: null });
    await enter({ colors: own(), showColours: false });
    expect(useRepair.getState().view.textures).toBe(false);
    expect(shownColours(session().mesh)).toBeUndefined();
    useRepair.getState().setView({ textures: true });
    expect(shownColours(session().mesh)).toBeDefined();
    useRepair.setState({ session: null });
    await enter({});
    expect(useRepair.getState().view.textures).toBe(false);
    expect(coloursOf(session().mesh)).toBeUndefined();
  });

  it("carries each triangle's colour through an action, gives new ones the part's, and follows undo and redo", async () => {
    await enter({ colors: own() });
    const first = session().mesh;
    const made = { positions: first.positions, indices: Uint32Array.from([...first.indices.subarray(0, 9), 0, 1, 2]) };
    ipc.runRepair.mockResolvedValueOnce(result(made, { origin: Uint32Array.from([7, 2, 11, 0xffffffff]) }));
    await runAction("close_all_holes");
    expect(ipc.runRepair.mock.calls[1][2].withOrigin).toBe(true);
    expect(session().mesh).toBe(made);
    expect([...coloursOf(made)!]).toEqual([7, 0, 100, 2, 0, 100, 11, 0, 100, 255, 128, 0]);
    undoRepair();
    expect(reds(session().mesh)).toEqual([...Array(12).keys()]);
    redoRepair();
    expect(reds(session().mesh)).toEqual([7, 2, 11, 255]);
    // An action that keeps the triangles sends no origin.
    const moved = { positions: made.positions.slice(), indices: made.indices };
    ipc.runRepair.mockResolvedValueOnce(result(moved, { origin: null }));
    await runAction("smooth_triangles");
    expect(reds(session().mesh)).toEqual([7, 2, 11, 255]);
    // And a mesh tool's result follows its origin too.
    const less = { positions: made.positions, indices: made.indices.slice(0, 6) };
    expect(applyToolResult("Reduce", moved, less, Uint32Array.from([3, 0]))).toBe(true);
    expect(reds(session().mesh)).toEqual([255, 7]);
  });

  it("does not ask Rust for origins without colours", async () => {
    await enter({});
    ipc.runRepair.mockResolvedValueOnce(result(makeBox([1, 1, 1]), {}));
    await runAction("close_all_holes");
    expect(ipc.runRepair.mock.calls[1][2].withOrigin).toBeUndefined();
    expect(coloursOf(session().mesh)).toBeUndefined();
  });
});

describe("Apply repair", () => {
  const parts = () => useStore.getState().parts;
  const colours = () => parts().map((p) => (p.colors ? [...p.colors] : null));

  /** A repair that keeps triangles 7, 2 and 11 and adds one. */
  async function repairIt() {
    const first = session().mesh;
    const made = { positions: first.positions, indices: Uint32Array.from([...first.indices.subarray(0, 9), 0, 1, 2]) };
    ipc.runRepair.mockResolvedValueOnce(result(made, { origin: Uint32Array.from([7, 2, 11, 0xffffffff]) }));
    await runAction("close_all_holes");
    return made;
  }
  const kept = [7, 0, 100, 2, 0, 100, 11, 0, 100, 255, 128, 0];

  it("keeps the colours in place of the old part, through undo, redo and a saved project", async () => {
    await enter({ colors: own() });
    const made = await repairIt();
    const working = coloursOf(made);
    applyRepair("remove");
    expect(colours()).toEqual([kept]);
    // The very array the working copy had, 3 bytes a triangle: applying makes no second one.
    expect(parts()[0].colors).toBe(working);
    expect(working!.byteLength).toBe(3 * 4);
    useStore.getState().undo();
    expect(colours()).toEqual([[...own()]]);
    useStore.getState().redo();
    expect(colours()).toEqual([kept]);
    const { meshes } = projectOut(useStore.getState());
    useStore.getState().newProject();
    useStore.getState().addParts(meshes.map((m) => projectPart({ ...m, stats: null, edges: null })));
    expect(colours()).toEqual([kept]);
  });

  it("gives them to the repaired copy when the old part stays, and leaves the old one's alone", async () => {
    for (const mode of ["keep", "compare"] as const) {
      useStore.getState().newProject();
      await enter({ colors: own(), showColours: false });
      await repairIt();
      applyRepair(mode);
      expect(colours()).toEqual([[...own()], kept]);
      // Hidden colours stay hidden.
      expect(parts().map((p) => p.showColours)).toEqual([false, false]);
      useStore.getState().undo();
      expect(colours()).toEqual([[...own()]]);
      useStore.getState().redo();
      expect(colours()).toEqual([[...own()], kept]);
    }
  });

  it("turns a picture into one colour per triangle", async () => {
    const deck = { name: "deck.png", type: "image/png", data: "iVBORw0=" };
    const pixels = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) };
    setDecoded(deck, { bitmap: { width: 1, height: 1 } as ImageBitmap, pixels });
    // The picture lies on triangle 7 only; the others have the part's colour.
    const picture = new Uint32Array(12).fill(NO_PICTURE);
    picture[7] = 0;
    await enter({ paint: { uv: new Float32Array(72), picture, pictures: [deck] } });
    await repairIt();
    applyRepair("remove");
    expect(colours()).toEqual([[1, 2, 3, 255, 128, 0, 255, 128, 0, 255, 128, 0]]);
    expect(parts()[0].paint).toBeUndefined();
    useStore.getState().undo();
    expect(parts()[0].paint?.pictures).toEqual([deck]);
  });

  it("gives a part without colours none", async () => {
    await enter({});
    await repairIt();
    applyRepair("remove");
    expect(colours()).toEqual([null]);
  });
});

describe("Colours without Apply repair", () => {
  const parts = () => useStore.getState().parts;

  it("stay on every part of Repair many parts at once", async () => {
    const mesh = makeBox([10, 10, 10]);
    useStore.getState().addParts([
      { name: "Hull", mesh, color: "#ff8000", colors: own(), showColours: false },
      { name: "Mast", mesh: makeBox([1, 1, 9]) },
    ]);
    useStore.setState({ selection: [] });
    const made = { positions: mesh.positions, indices: Uint32Array.from([...mesh.indices.subarray(0, 6), 0, 1, 2]) };
    ipc.runRepair.mockResolvedValueOnce(result(made, { origin: Uint32Array.from([4, 9, 0xffffffff]) }));
    ipc.runRepair.mockResolvedValueOnce(result(makeBox([1, 1, 8]), {}));
    await batchRepair();
    expect(ipc.runRepair.mock.calls.map((c) => c[2].withOrigin)).toEqual([true, undefined]);
    expect(parts().map((p) => p.colors && [...p.colors])).toEqual([[4, 0, 100, 9, 0, 100, 255, 128, 0], undefined]);
    expect(parts()[0].showColours).toBe(false);
  });

  it("go along with an extracted selection", async () => {
    await enter({ colors: own() });
    const selection = new Uint8Array(12);
    selection[3] = selection[8] = 1;
    useRepair.setState({ session: { ...session(), selection, selectedCount: 2 } });
    await extractSelection(false);
    expect([...parts()[1].colors!]).toEqual([3, 0, 100, 8, 0, 100]);
  });
});
