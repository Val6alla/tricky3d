import { beforeEach, describe, expect, it, vi } from "vitest";

// Rust is a stand-in: it says where each piece is, as src-tauri/src/repair/shape.rs find_loose would.
const ipc = vi.hoisted(() => ({ findPieces: vi.fn(), runRepair: vi.fn() }));
const view = vi.hoisted(() => ({ holdView: vi.fn(), zoomToBounds: vi.fn() }));
vi.mock("../viewport/api", () => ({ viewport: view, registerViewport: vi.fn() }));
vi.mock("../repair/ipc", async (importOriginal) => ({ ...(await importOriginal<typeof import("../repair/ipc")>()), ...ipc }));

import { projectMesh, projectPart } from "../io/files";
import { makeBox, translation } from "../mesh";
import { featureById } from "../features";
import { applyRepair, enterRepair, isRepairing } from "../repair/session";
import { useRepair } from "../repair/store";
import type { LoosePiece, ShapeCheck } from "../repair/types";
import { useStore, type MeshData, type Part, type Vec3 } from "../store";
import { useUi } from "../ui";
import { carriedLoose, pieceText, settledPieces, type LooseEntry } from "./carry";
import { dismissLoose, hideLoose, loosePieces, onLooseRow, removeLoose, repairLoose, settleAll, shownLoose, startLoosePieces, toggleLoose, useLoose } from "./pieces";

const s = () => useStore.getState();
const labels = () => s().history.past.map((e) => e.label);
const part = (name: string) => s().parts.find((p) => p.name === name) as Part;
const piece = (at = 0): LoosePiece => ({ volume: 8, bounds: [[at, 0, 0], [at + 2, 2, 2]] as [Vec3, Vec3], triangle: 12 });

/** Two boxes in one mesh: the part, and the piece (its triangles 12 to 23). */
function withPiece(): MeshData {
  const [a, b] = [makeBox([20, 20, 20]), makeBox([2, 2, 2])];
  return { positions: Float32Array.from([...a.positions, ...b.positions]), indices: Uint32Array.from([...a.indices, ...b.indices.map((i) => i + a.positions.length / 3)]) };
}

const add = (name: string, loose: LooseEntry[] = [piece()], matrix = translation(0, 0, 0)) => s().addParts([{ name, mesh: withPiece(), matrix, loose }], "Add")[0];

// Toasts set a timer on it.
vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });

let stop = () => {};
beforeEach(() => {
  stop();
  if (isRepairing()) useRepair.setState({ session: null });
  s().newProject();
  hideLoose();
  ipc.findPieces.mockReset().mockImplementation(async (_mesh: MeshData, pieces: LooseEntry[]) => pieces.map(({ frame: _, ...p }) => ({ ...p, triangle: 12 })));
  ipc.runRepair.mockReset().mockImplementation(async (mesh: MeshData) => ({ changed: false, mesh, stats: null, edges: null, selection: new Uint32Array(0), selected: false, reports: [], status: null, highlights: null, warnings: [] }));
  view.holdView.mockReset().mockReturnValue(() => {});
  view.zoomToBounds.mockReset();
  stop = startLoosePieces();
});

describe("a part's loose pieces", () => {
  it("show only once they were found in the mesh, and one that is gone or joined loses its row", async () => {
    add("Part", [piece(), piece(10)]);
    expect(loosePieces(part("Part"))).toEqual([]);
    ipc.findPieces.mockImplementationOnce(async () => [null, { ...piece(10), triangle: 12 }]);
    await settleAll();
    expect(loosePieces(part("Part"))).toEqual([piece(10)]);
    // Nothing is known when Rust could not look: no rows, and it is not asked over and over.
    vi.spyOn(console, "error").mockImplementation(() => {});
    add("Other");
    ipc.findPieces.mockReset().mockRejectedValue("damaged");
    await settleAll();
    await settleAll();
    expect(loosePieces(part("Other"))).toEqual([]);
    expect(ipc.findPieces).toHaveBeenCalledTimes(1);
  });

  it("move with the part, go with its copies, and follow undo and redo", async () => {
    const id = add("Part");
    await settleAll();
    s().setPartMatrices(new Map([[id, translation(50, 0, 0)]]), "Move");
    expect(loosePieces(part("Part"))).toHaveLength(1);
    s().duplicateParts([id]);
    s().select([id]);
    s().copySelected();
    s().pasteClipboard();
    expect(s().parts.map((p) => loosePieces(p).length)).toEqual([1, 1, 1]);
    // An edit's result is looked at anew; undo brings the old mesh back with its rows, without asking again.
    ipc.findPieces.mockImplementationOnce(async () => [null]);
    s().replaceParts([{ remove: [id], add: [{ name: "Cut", mesh: makeBox([5, 5, 5]) }] }], "Cut");
    await settleAll();
    expect(loosePieces(part("Cut"))).toEqual([]);
    const asked = ipc.findPieces.mock.calls.length;
    s().undo();
    expect(loosePieces(part("Part"))).toHaveLength(1);
    s().redo();
    expect(loosePieces(part("Cut"))).toEqual([]);
    expect(ipc.findPieces).toHaveBeenCalledTimes(asked);
  });

  it("are looked for where the old part stood when an edit bakes its matrix or turns its frame", () => {
    const turned = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 100, 0, 0, 1];
    const from = { ...part("none"), mesh: withPiece(), matrix: turned, loose: [piece()] } as Part;
    const [entry] = carriedLoose([from], translation(0, 0, 0));
    expect(entry.bounds).toEqual(piece().bounds);
    // The point (99, 1, 1) of the scene was the piece's middle (1, 1, 1).
    const f = entry.frame as number[];
    const at = [0, 1, 2].map((k) => f[k] * 99 + f[4 + k] * 1 + f[8 + k] * 1 + f[12 + k]);
    at.forEach((v) => expect(v).toBeCloseTo(1, 9));
    // The same frame: the entry as it is, and the same piece only once.
    expect(carriedLoose([from], turned, [piece()])).toEqual([piece()]);
  });

  it("come through a project file, checked field by field", async () => {
    add("Part");
    await settleAll();
    const saved = projectMesh(part("Part"));
    const load = (extras?: string) => projectPart({ name: "Part", matrix: null, mesh: saved.mesh, stats: null, edges: null, extras });
    expect(load(saved.extras).loose).toEqual([{ ...piece(), triangle: 0 }]);
    expect(load(undefined).loose).toBeUndefined();
    for (const bad of ["{", "[]", '{"loose":7}', '{"loose":[{"volume":-1,"bounds":[[0,0,0],[1,1,1]]}]}', '{"loose":[{"volume":1,"bounds":[[2,0,0],[1,1,1]]}]}', '{"loose":[{"volume":1,"bounds":[[0,0,0],[1,1,1]],"frame":[1]}]}']) {
      expect(load(bad).loose).toBeUndefined();
    }
    // Opened: found in the mesh again before it shows.
    s().loadProject({ name: "P", path: null, platform: [200, 200, 200], parts: [load(saved.extras)] });
    expect(settledPieces(part("Part"))).toBeNull();
    await settleAll();
    expect(loosePieces(part("Part"))).toEqual([piece()]);
  });

  it("say their size as the part is scaled", () => {
    expect(pieceText(piece())).toBe("2.00 × 2.00 × 2.00 mm, 8.00 mm³");
    expect(pieceText(piece(), [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 5, 5, 1])).toBe("4.00 × 2.00 × 2.00 mm, 16.00 mm³");
  });
});

describe("Apply repair", () => {
  const shape = (): ShapeCheck => ({ alarming: true, summary: ["A piece came loose."], places: [], placeCount: 0, loose: [piece()], codes: new Uint32Array(24) });

  it.each(["remove", "keep", "compare"] as const)("%s: the repaired part has its loose pieces, those of earlier runs too", async (mode) => {
    const id = s().addParts([{ name: "Part", mesh: makeBox([9, 9, 9]), loose: [piece(30)] }], "Add")[0];
    await settleAll();
    enterRepair(id);
    const session = useRepair.getState().session!;
    expect(session.shape?.loose).toEqual([piece(30)]);
    useRepair.setState({ session: { ...session, mesh: withPiece(), shape: shape() } });
    applyRepair(mode);
    await settleAll();
    const repaired = part(mode === "remove" ? "Part" : "Part (repaired)");
    expect(loosePieces(repaired).map((p) => p.bounds[0][0])).toEqual([0, 30]);
    expect(labels()[labels().length - 1]).toBe("Repair");
    s().undo();
    expect(s().parts.map((p) => p.id)).toEqual([id]);
    s().redo();
    expect(loosePieces(part(repaired.name))).toHaveLength(2);
  });
});

describe("a loose piece's row", () => {
  it("zooms to the piece where the part stands and goes back on the second click", async () => {
    const back = vi.fn();
    view.holdView.mockReturnValue(back);
    const id = add("Part", [piece()], translation(100, 0, 0));
    await settleAll();
    toggleLoose(id, 0);
    expect(shownLoose()?.piece).toEqual(piece());
    expect(view.zoomToBounds).toHaveBeenCalledWith({ min: [99.5, -0.5, -0.5], max: [102.5, 2.5, 2.5] });
    toggleLoose(id, 0);
    expect(shownLoose()).toBeNull();
    expect(back).toHaveBeenCalledTimes(1);
    // An undo that takes the part away, and a mode that opens, stop showing it too.
    toggleLoose(id, 0);
    s().undo();
    expect(useLoose.getState().shown).toBeNull();
    s().redo();
    toggleLoose(id, 0);
    enterRepair(id);
    expect(useLoose.getState().shown).toBeNull();
    expect(back).toHaveBeenCalledTimes(3);
  });

  it("selects the part, and the selection stays when one goes back", async () => {
    const id = add("Part");
    s().addParts([{ name: "Other", mesh: makeBox([1, 1, 1]) }], "Add");
    await settleAll();
    expect(s().selection).not.toEqual([id]);
    toggleLoose(id, 0);
    expect(s().selection).toEqual([id]);
    hideLoose();
    expect(s().selection).toEqual([id]);
  });

  it("keeps the part from Delete while it is on show, and says what to do", async () => {
    const id = add("Part");
    await settleAll();
    toggleLoose(id, 0);
    featureById("context.delete")!.run!();
    expect(s().parts.map((p) => p.id)).toEqual([id]);
    const said = useUi.getState().toasts;
    expect(said[said.length - 1].message).toMatch(/Press Esc first.*right-click/);
    expect(shownLoose()).not.toBeNull();
    hideLoose();
    featureById("context.delete")!.run!();
    expect(s().parts).toEqual([]);
    s().undo();
  });

  it("goes back when a cut, a perforation or a base plate opens", async () => {
    const id = add("Part");
    await settleAll();
    const back = vi.fn();
    view.holdView.mockReturnValue(back);
    const open = [() => useUi.getState().setPanelTool("cut"), () => useUi.getState().setPanelTool("free-cut"), () => useUi.getState().openDialog({ kind: "perforation" }), () => useUi.getState().openDialog({ kind: "base-plate" })];
    for (const [i, run] of open.entries()) {
      toggleLoose(id, 0);
      expect(shownLoose()).not.toBeNull();
      run();
      expect(shownLoose()).toBeNull();
      expect(back).toHaveBeenCalledTimes(i + 1);
      useUi.setState({ panelTool: null, dialog: null });
    }
    // Moving does not.
    toggleLoose(id, 0);
    useUi.getState().setPanelTool("translate");
    expect(shownLoose()).not.toBeNull();
    useUi.setState({ panelTool: null });
  });

  it("opens repair mode on the part with that piece on show", async () => {
    const id = add("Part", [piece(), piece(10)], translation(100, 0, 0));
    await settleAll();
    repairLoose(id, 1);
    expect(useRepair.getState().session?.partId).toBe(id);
    expect(useRepair.getState().session?.shape?.loose[1].bounds).toEqual([[110, 0, 0], [112, 2, 2]]);
    expect(useRepair.getState().shownPiece).toBe(1);
  });

  it("dismisses the row and leaves the piece, as one undo step", async () => {
    const id = add("Part", [piece(), piece(10)]);
    await settleAll();
    const mesh = part("Part").mesh;
    useUi.getState().openContextMenu({ x: 0, y: 0, point: null, place: "loose", loose: { partId: id, index: 0 } });
    onLooseRow(dismissLoose)();
    expect(loosePieces(part("Part"))).toEqual([piece(10)]);
    expect(part("Part").mesh).toBe(mesh);
    dismissLoose(id, 0);
    expect(loosePieces(part("Part"))).toEqual([]);
    enterRepair(id);
    expect(useRepair.getState().session?.shape).toBeNull();
    useRepair.setState({ session: null });
    s().undo();
    s().undo();
    expect(loosePieces(part("Part"))).toHaveLength(2);
  });

  it("removes exactly the piece's triangles as one undo step, and never from a locked part", async () => {
    const id = add("Part", [piece()], translation(7, 0, 0));
    await settleAll();
    s().setPartLocked(id, true);
    await removeLoose(id, 0);
    expect(ipc.runRepair).not.toHaveBeenCalled();
    s().setPartLocked(id, false);
    const rest = makeBox([20, 20, 20]);
    ipc.runRepair.mockImplementationOnce(async () => ({ changed: true, mesh: rest }));
    ipc.findPieces.mockImplementationOnce(async () => [null]);
    await removeLoose(id, 0);
    const [mesh, steps, options] = ipc.runRepair.mock.calls[0];
    expect(mesh.indices).toHaveLength(72);
    expect(steps[0].type).toBe("remove_selected_triangles");
    expect([...options.selection]).toEqual([12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(part("Part").mesh).toBe(rest);
    expect(part("Part").matrix).toEqual(translation(7, 0, 0));
    await settleAll();
    expect(loosePieces(part("Part"))).toEqual([]);
    expect(labels()[labels().length - 1]).toBe("Remove loose piece");
    s().undo();
    expect(loosePieces(part("Part"))).toHaveLength(1);
  });
});
