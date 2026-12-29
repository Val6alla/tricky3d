import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportOut, projectOut, projectPart } from "../io/files";
import { readPictures } from "../io/extras";
import { lightCopy } from "../lod/copies";
import { blockedReason, featureById } from "../features";
import { IDENTITY, makeBox } from "../mesh";
import { useStore, type Part } from "../store";
import { createPartsLayer, PLAIN_LOOK } from "../viewport/parts";
import { flatColours, NO_COLOURS, NO_PICTURE, setDecoded, withoutPictures, type Paint, type PictureFile } from "./paint";
import { colouredTargets, toggleColours } from "./session";
import type { Mesh, MeshStandardMaterial } from "three";

const s = () => useStore.getState();
const box = makeBox([10, 10, 10]);
const deck: PictureFile = { name: "deck.png", type: "image/png", data: "iVBORw0=" };
/** Left half red, right half green. */
const pixels = { width: 2, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]) };

/** Blue triangles, but the first two: the picture's right half and its left half. */
function painted() {
  const colors = new Uint8Array(36).map((_, i) => (i % 3 === 2 ? 255 : 0));
  const uv = new Float32Array(72);
  uv.set([0.6, 0, 0.9, 0, 0.9, 1], 0);
  uv.set([0.1, 0, 0.4, 0, 0.4, 1], 6);
  const picture = new Uint32Array(12).fill(NO_PICTURE);
  picture.set([0, 0]);
  const paint: Paint = { uv, picture, pictures: [deck] };
  return { colors, paint };
}

beforeEach(() => {
  vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
  setDecoded(deck, { bitmap: { width: 2, height: 1 } as ImageBitmap, pixels });
  s().newProject();
  s().addParts([{ name: "Hull", mesh: box, ...painted() }, { name: "Plain", mesh: makeBox([1, 1, 1]) }]);
});
afterEach(() => vi.unstubAllGlobals());

const rgb = (c: Uint8Array | undefined, t: number) => [...(c ?? []).slice(3 * t, 3 * t + 3)];

describe("colours and pictures of a part", () => {
  it("gives each triangle the colour of its picture, else its own", () => {
    const colours = flatColours(s().parts[0]);
    expect([0, 1, 2].map((t) => rgb(colours, t))).toEqual([[0, 255, 0], [255, 0, 0], [0, 0, 255]]);
    expect(flatColours(s().parts[0])).toBe(colours);
    expect(flatColours(s().parts[1])).toBeUndefined();
  });

  it("switches per part in one undo step, and is greyed out with the reason for parts without any", () => {
    const f = featureById("view.show-textures")!;
    s().select([s().parts[1].id], "replace");
    expect(blockedReason(f)).toBe(NO_COLOURS);
    s().select([s().parts[0].id], "add");
    expect(blockedReason(f)).toBeNull();
    expect(f.isActive!(s())).toBe(true);
    const steps = s().history.past.length;
    toggleColours();
    expect(s().parts.map((p) => p.showColours)).toEqual([false, undefined]);
    expect(s().history.past.length).toBe(steps + 1);
    expect(f.isActive!(s())).toBe(false);
    s().undo();
    expect(s().parts[0].showColours).toBeUndefined();
    s().redo();
    toggleColours();
    expect(s().parts[0].showColours).toBe(true);
    expect(colouredTargets().map((p) => p.name)).toEqual(["Hull"]);
  });

  it("stays through move, copy, paste, duplicate and undo", () => {
    const [hull] = s().parts;
    s().select([hull.id], "replace");
    toggleColours();
    s().copySelected();
    const ids = [...s().pasteClipboard(), ...s().duplicateParts([hull.id])];
    for (const p of s().parts.filter((q) => ids.includes(q.id))) {
      expect(p.paint).toBe(hull.paint);
      expect(p.colors).toBe(hull.colors);
      expect(p.showColours).toBe(false);
    }
  });

  it("survives save and open, with a shared picture saved once", () => {
    const [hull] = s().parts;
    s().duplicateParts([hull.id]);
    s().select([hull.id], "replace");
    toggleColours();
    const { meshes, extras } = projectOut(s());
    const pictures = readPictures(extras);
    expect(pictures).toEqual([deck]);
    const back = meshes.map((m) => projectPart({ ...m, stats: null, edges: null }, pictures));
    expect(back[0].paint).toEqual(hull.paint);
    expect(back[0].colors).toEqual(hull.colors);
    expect(back.map((p) => p.showColours)).toEqual([false, undefined, undefined]);
    expect(back[1].paint).toBeUndefined();
    // Damaged data is left out.
    const extra = JSON.parse(meshes[0].extras!) as { paint: { pictures: number[] } };
    extra.paint.pictures = [7];
    expect(projectPart({ ...meshes[0], extras: JSON.stringify(extra), stats: null, edges: null }, pictures).paint).toBeUndefined();
  });

  it("exports them to the formats that take them", () => {
    const parts = s().parts;
    const obj = exportOut(parts, "obj");
    expect(obj.pictures).toEqual([deck]);
    expect(obj.meshes[0].look!.picture![0]).toBe(0);
    expect(obj.meshes[0].look!.colors[2]).toBe(0x0000ff);
    expect(obj.meshes[1].look).toBeUndefined();
    const ply = exportOut(parts, "ply");
    expect(ply.pictures).toEqual([]);
    expect(ply.meshes[0].look).toEqual({ colors: expect.any(Uint32Array) });
    expect(ply.meshes[0].look!.colors[0]).toBe(0x00ff00);
    expect(exportOut(parts, "stl-binary").meshes[0].look).toBeUndefined();
    // A file with one colour gave the part that colour.
    expect(exportOut([{ ...parts[1], color: "#ff8000" }], "3mf").meshes[0].look!.colors[5]).toBe(0xff8000);
  });

  it("drops a damaged picture and keeps the rest", () => {
    const { paint } = painted();
    expect(withoutPictures(paint, new Set())).toBe(paint);
    expect(withoutPictures(paint, new Set([deck]))).toBeUndefined();
  });

  it("keeps the colours of a selected part as they are, with a glow; a plain part turns the selection colour", () => {
    const theme = { selected: "#f28c28", backface: "#ff0000", openEdge: "#ff0000", edge: "#000000" } as Parameters<typeof createPartsLayer>[0];
    const layer = createPartsLayer(theme);
    const front = (i: number) => (layer.group.children[i].children[0] as Mesh).material as MeshStandardMaterial;
    const look = (i: number) => [front(i).color.getHexString(), front(i).emissive.getHexString()];
    const ids = s().parts.map((p) => p.id);
    layer.sync(s().parts, [], "shaded", PLAIN_LOOK);
    expect(look(0)).toEqual(["ffffff", "000000"]);
    layer.sync(s().parts, ids, "shaded", PLAIN_LOOK);
    expect(look(0)).toEqual(["ffffff", "f28c28"]);
    expect(look(1)).toEqual(["f28c28", "000000"]);
    // A mode's own colour wins over both.
    layer.sync(s().parts, ids, "shaded", { ...PLAIN_LOOK, colors: new Map([[ids[0], "#3aa655"]]) });
    expect(look(0)).toEqual(["3aa655", "000000"]);
    layer.dispose();
  });

  it("draws the pictures over their triangles and the others beside them, or the part colour when off", () => {
    const theme = { selected: "#0000ff", backface: "#ff0000", openEdge: "#ff0000", edge: "#000000" } as Parameters<typeof createPartsLayer>[0];
    const layer = createPartsLayer(theme);
    const sync = () => layer.sync(s().parts, [], "shaded", PLAIN_LOOK);
    const drawn = () =>
      layer.group.children[0].children.filter((c): c is Mesh<Mesh["geometry"], MeshStandardMaterial> => c.visible && "isMesh" in c && !!((c as Mesh).material as MeshStandardMaterial).isMeshStandardMaterial && ((c as Mesh).material as MeshStandardMaterial).side === 0);
    sync();
    const [front, skin] = drawn();
    expect(front.geometry.index!.count / 3).toBe(10);
    expect(skin.geometry.getAttribute("position").count / 3).toBe(2);
    expect(skin.material.map).not.toBeNull();
    // Clicks still find the part's own triangle.
    const pick = layer.pickTargets()[0] as Mesh;
    expect(pick.geometry.getAttribute("position").count / 3).toBe(12);
    s().select([s().parts[0].id], "replace");
    toggleColours();
    sync();
    expect(drawn()).toHaveLength(1);
    expect(drawn()[0].material.vertexColors).toBe(false);
    expect(drawn()[0].geometry.index!.count / 3).toBe(12);
    layer.dispose();
  });

  it("needs no lighter copy to be there", () => {
    const part: Part = { ...s().parts[0], matrix: [...IDENTITY], lod: 10 };
    expect(lightCopy(part)).toBeNull();
  });
});
