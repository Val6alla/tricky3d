import { Raycaster, Vector3, type Mesh } from "three";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => ({ invoke: vi.fn(), wait: null as Promise<void> | null }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({ ...(await importOriginal<typeof import("@tauri-apps/api/core")>()), invoke: rust.invoke, isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

import { decodeBundle, encodeBundle } from "../io/bundle";
import { readPartExtras, writePartExtras } from "../io/extras";
import { CANCELLED } from "../repair/ipc";
import { useStore, type MeshData } from "../store";
import { useUi } from "../ui";
import { createPartsLayer, PLAIN_LOOK } from "../viewport/parts";
import type { VpTheme } from "../viewport/theme";
import { copiesReady, lightCopy, lodText, setLevelOfDetail } from "./copies";

vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });

const s = () => useStore.getState();

/** A flat sheet of 2 · n² triangles at z = 0, facing up. */
function sheet(n: number): MeshData {
  const positions = new Float32Array((n + 1) ** 2 * 3);
  for (let i = 0; i <= n; i++) for (let k = 0; k <= n; k++) positions.set([i, k, 0], 3 * (i * (n + 1) + k));
  const indices = new Uint32Array(6 * n * n);
  let at = 0;
  for (let i = 0; i < n; i++)
    for (let k = 0; k < n; k++) {
      const a = i * (n + 1) + k;
      indices.set([a, a + n + 1, a + n + 2, a, a + n + 2, a + 1], at);
      at += 6;
    }
  return { positions, indices };
}

const theme = new Proxy({}, { get: () => "#808080" }) as VpTheme;

beforeEach(() => {
  s().newProject();
  useUi.setState({ toasts: [], tasks: [] });
  rust.wait = null;
  rust.invoke.mockReset();
  // Stands in for Rust: the last triangles, as many as asked.
  rust.invoke.mockImplementation(async (command: string, request: ArrayBuffer) => {
    if (command !== "lighten") return null;
    await rust.wait;
    const { meta, meshes } = decodeBundle<{ target: number }, object>(request);
    const { positions, indices } = meshes[0];
    const first = indices.length / 3 - meta.target;
    const origin = Uint32Array.from({ length: meta.target }, (_, i) => first + i);
    return encodeBundle({}, [{ info: {}, positions, indices: indices.slice(3 * first), extra: { origin } }]);
  });
});

function addSheet(n: number, extra: object = {}) {
  const [id] = s().addParts([{ name: "Hull", mesh: sheet(n), ...extra }], "Add");
  return id;
}

const layerOf = () => {
  const layer = createPartsLayer(theme);
  const sync = () => layer.sync(s().parts, s().selection, "shaded", PLAIN_LOOK);
  sync();
  /** Triangles the visible surfaces draw. */
  const drawn = () => {
    const front = layer.group.children[0].children[0] as Mesh;
    return (front.geometry.index?.count ?? front.geometry.getAttribute("position").count) / 3;
  };
  return { layer, sync, drawn };
};

describe("level of detail", () => {
  it("draws a tenth at 10%, while the part and a click on it stay whole", async () => {
    addSheet(100);
    const { mesh } = s().parts[0];
    const { layer, sync, drawn } = layerOf();
    setLevelOfDetail(10);
    sync();
    expect(drawn()).toBe(20_000);
    await copiesReady();
    sync();
    expect(drawn()).toBe(2_000);
    expect(s().parts[0].mesh).toBe(mesh);
    const ray = new Raycaster(new Vector3(3.7, 5.2, 10), new Vector3(0, 0, -1));
    const [hit] = ray.intersectObjects(layer.pickTargets(), false);
    expect(hit.faceIndex).toBe(2 * (3 * 100 + 5));
    s().undo();
    sync();
    expect(drawn()).toBe(20_000);
    s().redo();
    sync();
    expect(drawn()).toBe(2_000);
    layer.dispose();
  });

  it("makes a new copy after an edit, and keeps its colours on the copy", async () => {
    const colors = new Uint8Array(20_000 * 3).map((_, i) => Math.floor(i / 3) % 251);
    const id = addSheet(100, { colors, lod: 50 });
    await copiesReady();
    const copy = lightCopy(s().parts[0])!;
    expect(lightCopy(s().parts[0])).toBe(copy);
    expect([...copy.colors!.slice(0, 6)]).toEqual([10_000 % 251, 10_000 % 251, 10_000 % 251, 10_001 % 251, 10_001 % 251, 10_001 % 251]);
    s().replaceParts([{ remove: [id], add: [{ name: "Hull", mesh: sheet(100) }] }], "Repair");
    expect(lightCopy(s().parts[0])).toBeNull();
    await copiesReady();
    expect(lightCopy(s().parts[0])).not.toBeNull();
    expect(lightCopy(s().parts[0])).not.toBe(copy);
  });

  it("stays with what a repair and a cut make, and comes back with undo", () => {
    const levels = () => s().parts.map((p) => p.lod);
    const hull = addSheet(4);
    const mast = addSheet(4, { lod: 50 });
    s().select([hull]);
    setLevelOfDetail(10);
    const [repaired] = s().replaceParts([{ remove: [hull], add: [{ name: "Hull", mesh: sheet(4) }] }], "Repair");
    expect(levels()).toEqual([10, 50]);
    const halves = s().replaceParts([{ remove: [repaired], add: [{ name: "below", mesh: sheet(3) }, { name: "above", mesh: sheet(3) }] }], "Cut");
    expect(levels()).toEqual([10, 10, 50]);
    // The first part's level for a merge; one the edit gives itself; none for a part made from nothing.
    s().replaceParts([{ remove: [halves[1], mast], add: [{ name: "Merged", mesh: sheet(3) }] }], "Merge");
    expect(levels()).toEqual([10, 10]);
    s().replaceParts([{ remove: [], add: [{ name: "Kept", mesh: sheet(3) }], after: halves[0] }, { remove: [], add: [{ name: "Own", mesh: sheet(3), lod: 25 }], after: halves[0] }, { remove: [], add: [{ name: "New", mesh: sheet(3) }] }], "Edit");
    expect(s().parts.map((p) => [p.name, p.lod])).toEqual([["below", 10], ["Kept", 10], ["Own", 25], ["Merged", 10], ["New", undefined]]);
    s().undo();
    s().undo();
    s().undo();
    expect(levels()).toEqual([10, 50]);
    s().undo();
    expect(levels()).toEqual([10, 50]);
    s().undo();
    expect(levels()).toEqual([undefined, 50]);
  });

  it("at Automatic draws big parts lighter only while the view moves", async () => {
    addSheet(320, { lod: "auto" });
    await copiesReady();
    const { layer, drawn } = layerOf();
    expect(drawn()).toBe(204_800);
    expect(layer.setMoving(true)).toBe(true);
    expect(drawn()).toBe(20_480);
    expect(layer.setMoving(true)).toBe(false);
    layer.setMoving(false);
    expect(drawn()).toBe(204_800);
    layer.dispose();
  });

  it("leaves small parts alone", async () => {
    addSheet(10, { lod: 10 });
    addSheet(100, { lod: "auto" });
    await copiesReady();
    expect(rust.invoke).not.toHaveBeenCalledWith("lighten", expect.anything());
  });

  it("goes back to 100% on Cancel", async () => {
    addSheet(100, { lod: 25 });
    let answer = (_: unknown) => {};
    rust.wait = new Promise((_, reject) => (answer = reject));
    const ready = copiesReady();
    await vi.waitFor(() => expect(rust.invoke).toHaveBeenCalled());
    useUi.getState().tasks[0].cancel!();
    answer(CANCELLED);
    await ready;
    expect(s().parts[0].lod).toBe(100);
    expect(useUi.getState().tasks).toEqual([]);
  });

  it("is shown, saved with the project and copied", () => {
    expect([undefined, 100, "auto", 10].map((l) => lodText(l as never))).toEqual([null, null, "(auto)", "(10%)"]);
    const id = addSheet(4, { lod: 25 });
    expect(readPartExtras(writePartExtras(s().parts[0]))).toEqual({ lod: 25 });
    expect(readPartExtras('{"lod":33}')).toEqual({});
    s().duplicateParts([id]);
    s().select([id]);
    s().copySelected();
    s().pasteClipboard();
    expect(s().parts.map((p) => p.lod)).toEqual([25, 25, 25]);
  });
});
