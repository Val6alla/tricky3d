import { beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ runShape: vi.fn() }));
const view = vi.hoisted(() => ({ rayAt: vi.fn(), surfaceAt: vi.fn(), viewDirection: vi.fn(() => [0, 0, -1]) }));
vi.mock("./ipc", () => ipc);
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({ ...(await importOriginal<typeof import("@tauri-apps/api/core")>()), isTauri: () => true }));
vi.mock("../viewport/api", () => ({ viewport: view, registerViewport: vi.fn() }));

import { cutPlaneClick, pickCutPlane, planeThrough, useCutPreview } from "../cutPreview";
import { checkCut, checkPins, DEFAULT_PINS, defaultCutFields } from "../dialogs/CutForm";
import { checkFreeCut } from "../dialogs/FreeCutForm";
import { standingRefusal } from "../dialogs/refusal";
import { Raycaster, Sphere, Vector2, Vector3 } from "three";
import { makeBox, translation } from "../mesh";
import { CANCELLED } from "../repair/ipc";
import { useStore } from "../store";
import { useUi } from "../ui";
import { applyView, createCameras, PRESETS, rayFromCamera, setAspect } from "../viewport/cameras";
import { fitClipPlanes } from "../viewport/scene";
import { clearOutline, closeOutline, drawnOutline, drawOutline, finishPolygon, openOutline, outlineClick, outlineMove, useOutline } from "./outline";
import { notesText, runFreeCut, runJointCut } from "./session";

vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });

const s = () => useStore.getState();
const toasts = () => useUi.getState().toasts.map((t) => t.message);
const result = () => ({ mesh: makeBox([1, 1, 1]), stats: null, edges: new Float32Array(0) });
const pair = (notes: string[] = []) => ({ pieces: [{ side: "below", result: result() }, { side: "above", result: result() }], notes });
const PINS = { count: 2, spacing: 20, diameter: 3, length: 4, clearance: 0.1, wall: 0.8, square: false, swap: false };

beforeEach(() => {
  s().newProject();
  useUi.setState({ toasts: [], viewTool: null });
  useCutPreview.setState({ picked: null, points: [] });
  clearOutline();
  ipc.runShape.mockReset();
  // Looking down, 1 px to the mm, y down the screen.
  view.rayAt.mockImplementation((x: number, y: number) => ({ origin: [x, -y, 100], direction: [0, 0, -1] }));
});

const add = (...names: string[]) => s().addParts(names.map((name, i) => ({ name, mesh: makeBox([20, 20, 20]), matrix: translation(30 * i, 0, 0) })), "Add");

describe("cut with pins", () => {
  it("cuts every selected part as one undo step and says which pins were left out", async () => {
    const ids = add("Hull", "Mast", "Flag");
    s().select(ids);
    const note = "1 of 2 pins was left out.";
    ipc.runShape.mockResolvedValue([pair([note]), pair([note]), { pieces: [], notes: ["It is not closed. Run Extended repair on it first."] }]);
    expect(await runJointCut({ normal: [0, 0, 2], offset: 10 }, "selected", 5, { pins: PINS })).toEqual({ cut: true, refused: null });
    const [parts, tool] = ipc.runShape.mock.calls[0];
    expect(parts.map((p: { matrix: number[] }) => p.matrix[12])).toEqual([0, 30, 60]);
    expect(tool).toEqual({ type: "pins", normal: [0, 0, 1], offset: 5, gap: 5, pins: PINS });
    expect(s().parts.map((p) => p.name)).toEqual(["Hull (cut 1)", "Hull (cut 2)", "Mast (cut 1)", "Mast (cut 2)", "Flag"]);
    expect(toasts()).toEqual(["Cut into 4 parts", `Hull, Mast: ${note}\nFlag: It is not closed. Run Extended repair on it first.`]);
    s().undo();
    expect(s().parts.map((p) => p.id)).toEqual(ids);
  });

  it("changes nothing when cancelled, or when no part is cut", async () => {
    const ids = add("Hull");
    s().select(ids);
    ipc.runShape.mockRejectedValueOnce(CANCELLED);
    expect(await runJointCut({ normal: [0, 0, 1], offset: 0 }, "selected", 0, { pins: PINS })).toEqual({ cut: false, refused: null });
    ipc.runShape.mockResolvedValueOnce([{ pieces: [], notes: [] }]);
    expect(await runJointCut({ normal: [0, 0, 1], offset: 0 }, "selected", 0, { pins: PINS })).toMatchObject({ cut: false, refused: expect.stringContaining("does not cut") });
    expect(s().parts.map((p) => p.id)).toEqual(ids);
    expect(s().history.past).toHaveLength(1);
    expect(toasts()[1]).toContain("does not cut");
  });

  it("names at most three parts for one note", () => {
    const parts = ["A", "B", "C", "D", "E"].map((name) => ({ name }));
    expect(notesText(parts, parts.map(() => ({ notes: ["Too thin."] })))).toBe("A, B, C and 2 more: Too thin.");
    expect(notesText(parts, parts.map(() => ({ notes: [] })))).toBeNull();
  });

  it("checks the fields, and only the one in use of number and spacing", () => {
    expect(checkPins(DEFAULT_PINS)).toEqual({ pins: { ...PINS, spacing: 1 } });
    expect(checkPins({ ...DEFAULT_PINS, spread: "spacing", count: "x", spacing: "12.5" })).toMatchObject({ pins: { count: null, spacing: 12.5 } });
    expect(checkPins({ ...DEFAULT_PINS, count: "2.5" })).toMatchObject({ bad: "count" });
    expect(checkPins({ ...DEFAULT_PINS, clearance: "-1" })).toMatchObject({ bad: "clearance" });
    expect(checkPins({ ...DEFAULT_PINS, shape: "square" })).toMatchObject({ pins: { square: true } });
  });

  it("reads a groove's own fields, and only those", () => {
    const groove = { ...DEFAULT_PINS, shape: "groove" as const };
    expect(checkPins({ ...groove, count: "x", diameter: "" })).toEqual({ groove: { width: 2, height: 1.5, clearance: 0.1, wall: 0.8, swap: false } });
    expect(checkPins({ ...groove, width: "0" })).toEqual({ problem: "Enter a width from 0.5 to 100 mm.", bad: "width" });
    expect(checkPins({ ...DEFAULT_PINS, width: "0" })).toHaveProperty("pins");
  });

  it("cuts with a groove as one undo step", async () => {
    const ids = add("Hull");
    s().select(ids);
    const groove = { width: 2, height: 1.5, clearance: 0.1, wall: 0.8, swap: true };
    ipc.runShape.mockResolvedValue([pair()]);
    expect(await runJointCut({ normal: [0, 0, 2], offset: 10 }, "selected", 0, { groove })).toEqual({ cut: true, refused: null });
    expect(ipc.runShape.mock.calls[0][1]).toEqual({ type: "groove", normal: [0, 0, 1], offset: 5, gap: 0, groove });
    expect(s().history.past.map((e) => e.label)).toEqual(["Add", "Cut with a groove"]);
    s().undo();
    expect(s().parts.map((p) => p.id)).toEqual(ids);
  });
});

describe("a plane picked on the parts", () => {
  it("goes through three points, or along a face into the part", () => {
    expect(planeThrough([[0, 0, 5], [10, 0, 5], [0, 10, 5]])).toEqual({ normal: [0, 0, 1], offset: 5 });
    expect(planeThrough([[0, 0, 5], [0, 10, 5], [10, 0, 5]])).toEqual({ normal: [0, 0, 1], offset: 5 });
    expect(planeThrough([[0, 0, 0], [1, 1, 1], [2, 2, 2]])).toBeNull();
    pickCutPlane("cut-points");
    expect(useUi.getState().viewTool).toBe("cut-points");
    for (const point of [[0, 0, 5], [10, 0, 5], [0, 10, 5]] as [number, number, number][]) cutPlaneClick("cut-points", { point, normal: [0, 0, 1] });
    expect(useCutPreview.getState().picked).toEqual({ normal: [0, 0, 1], offset: 5 });
    expect(useUi.getState().viewTool).toBeNull();
    cutPlaneClick("cut-face", { point: [1, 2, 20], normal: [0, 0, 1] });
    const picked = useCutPreview.getState().picked!;
    expect(picked).toEqual({ normal: [0, 0, -1], offset: -20 });
    // 4 mm in: the plane z = 16.
    const box = { min: [0, 0, 0] as [number, number, number], max: [20, 20, 20] as [number, number, number] };
    expect(checkCut({ ...defaultCutFields([]), distance: "4" }, [], box, "selected", 1, picked).plane).toEqual({ normal: [0, 0, -1], offset: -16 });
  });
});

describe("free cut's outline", () => {
  it("is a polygon closed at its first corner or with Enter, in the plane square to the view", () => {
    drawOutline("cut-polygon");
    outlineClick("cut-polygon", 10, 10);
    outlineClick("cut-polygon", 50, 10);
    expect(finishPolygon()).toBe(true);
    expect(useOutline.getState().done).toBe(false);
    outlineMove(50, 40);
    expect(drawnOutline("cut-polygon", useOutline.getState())?.points).toHaveLength(3);
    outlineClick("cut-polygon", 50, 40);
    outlineClick("cut-polygon", 51, 40);
    outlineClick("cut-polygon", 12, 12);
    const o = useOutline.getState();
    expect(o).toMatchObject({ done: true, points: [[0, 0], [40, 0], [40, 30]], frame: { at: [10, -10, 100], u: [1, 0, 0], v: [0, -1, 0] } });
    expect(useUi.getState().viewTool).toBeNull();
    expect(drawnOutline(null, o)).toEqual({ closed: true, points: [[10, -10, 100], [50, -10, 100], [50, -40, 100]] });
  });

  it("is a rectangle or a circle with two clicks", () => {
    drawOutline("cut-rectangle");
    outlineClick("cut-rectangle", 0, 0);
    outlineClick("cut-rectangle", 0, 5);
    outlineClick("cut-rectangle", 20, 5);
    expect(useOutline.getState().points).toEqual([[0, 0], [20, 0], [20, 5], [0, 5]]);
    drawOutline("cut-circle");
    outlineClick("cut-circle", 0, 0);
    outlineClick("cut-circle", 3, 4);
    const { points } = useOutline.getState();
    expect(points).toHaveLength(64);
    for (const [x, y] of points) expect(Math.hypot(x, y)).toBeCloseTo(5, 9);
  });

  it("drops perspective while the tab is open", () => {
    s().setView({ projection: "perspective" });
    openOutline();
    expect(s().view.projection).toBe("orthographic");
    drawOutline("cut-polygon");
    closeOutline();
    expect(s().view.projection).toBe("perspective");
    expect(useUi.getState().viewTool).toBeNull();
  });

  it("cuts through or to a depth, and says what is missing", async () => {
    const outline = { outline: [[0, 0], [1, 0], [1, 1]] as [number, number][], at: [0, 0, 0] as [number, number, number], u: [1, 0, 0] as [number, number, number], v: [0, -1, 0] as [number, number, number] };
    expect(checkFreeCut({ through: true, depth: "x", gap: "0" }, outline, 1)).toEqual({ settings: { ...outline, depth: null, gap: 0 } });
    expect(checkFreeCut({ through: false, depth: "0.1", gap: "0.2" }, outline, 1)).toMatchObject({ bad: "depth" });
    expect(checkFreeCut({ through: true, depth: "5", gap: "0" }, null, 1)).toHaveProperty("problem");
    s().select(add("Hull"));
    ipc.runShape.mockResolvedValue([pair()]);
    expect(await runFreeCut({ ...outline, depth: 5, gap: 0.2 }, "selected")).toEqual({ cut: true, refused: null });
    expect(ipc.runShape.mock.calls[0][1]).toEqual({ type: "free-cut", ...outline, depth: 5, gap: 0.2 });
    expect(s().history.past.map((e) => e.label)).toEqual(["Add", "Free cut"]);
    // The piece from inside the outline is the one selected; one undo brings the part back.
    expect(toasts()).toEqual(["Cut into 2 parts"]);
    expect(s().parts.filter((p) => s().selection.includes(p.id)).map((p) => p.name)).toEqual(["Hull (cut 2)"]);
    s().undo();
    expect(s().parts.map((p) => p.name)).toEqual(["Hull"]);
  });

  it("keeps the reason of a refusal until something it depends on changes", async () => {
    s().select(add("Hull"));
    const why = "The part could not be cut cleanly.";
    ipc.runShape.mockResolvedValue([{ pieces: [], notes: [why] }]);
    const outcome = await runFreeCut({ outline: [[0, 0], [1, 0], [1, 1]], at: [0, 0, 0], u: [1, 0, 0], v: [0, -1, 0], depth: null, gap: 0 }, "selected");
    expect(outcome.cut).toBe(false);
    expect(outcome.refused).toContain(why);
    ipc.runShape.mockRejectedValueOnce("The outline crosses itself.");
    expect(await runJointCut({ normal: [0, 0, 1], offset: 0 }, "selected", 0, { pins: PINS })).toEqual({ cut: false, refused: "The outline crosses itself." });
    const [points, fields, parts, selection] = [[], {}, s().parts, s().selection];
    const refusal = { why, of: [points, fields, "selected", parts, selection] };
    expect(standingRefusal(refusal, [points, fields, "selected", parts, selection])).toBe(why);
    for (const now of [[[], fields, "selected", parts, selection], [points, {}, "selected", parts, selection], [points, fields, "all", parts, selection], [points, fields, "selected", parts, []]]) {
      expect(standingRefusal(refusal, now)).toBeNull();
    }
    expect(standingRefusal(null, [])).toBeNull();
  });

  it("lies as deep as the parts, between the near and the far plane, the whole ship in view or close by", () => {
    s().select(add("Hull"));
    const lens = createCameras();
    setAspect(lens, 1.5);
    const camera = lens.orthographic;
    const middle = new Vector3(10, 10, 10);
    const sphere = new Sphere(middle, 90);
    for (const preset of [PRESETS.iso, PRESETS.front, PRESETS.top]) {
      for (const halfHeight of [80, 0.5]) {
        const target = new Vector3();
        applyView(camera, { target: middle.clone(), ...preset, halfHeight }, target);
        camera.lookAt(target);
        camera.updateMatrixWorld();
        fitClipPlanes(camera, sphere, camera.position.distanceTo(target));
        // Rays as the engine casts them, over a view of 900 × 600.
        view.rayAt.mockImplementation((x: number, y: number) => {
          const raycaster = new Raycaster();
          rayFromCamera(raycaster, new Vector2(x / 450 - 1, 1 - y / 300), camera);
          const { origin, direction } = raycaster.ray;
          return { origin: origin.toArray(), direction: direction.toArray() };
        });
        drawOutline("cut-circle");
        outlineClick("cut-circle", 450, 300);
        outlineClick("cut-circle", 500, 300);
        const drawn = drawnOutline(null, useOutline.getState())!.points;
        expect(drawn).toHaveLength(64);
        for (const p of drawn) {
          const at = new Vector3(...p).project(camera);
          expect(Math.abs(at.z)).toBeLessThan(1);
          // Seen where it was drawn.
          expect(Math.hypot(at.x * 450, at.y * 300)).toBeCloseTo(50, 3);
        }
      }
    }
  });
});
