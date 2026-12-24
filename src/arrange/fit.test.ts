import { beforeEach, describe, expect, it, vi } from "vitest";
import { det3, transformPoint } from "../matrix";
import { makeBox, partBounds, translation } from "../mesh";
import { useStore, type Vec3 } from "../store";
import { useUi } from "../ui";
import { convertUnits, matchClick, matchMove, moveFrontLeft, startMatch, turnTo, useFit } from "./fit";

const s = () => useStore.getState();
const lastToast = () => useUi.getState().toasts[useUi.getState().toasts.length - 1]?.message;
const box = (i: number) => {
  const b = partBounds(s().parts[i])!;
  return [b.min, b.max].map((p) => p.map((v) => Math.round(v * 1e4) / 1e4 + 0));
};
function parts() {
  return s().addParts([
    { name: "A", mesh: makeBox([10, 10, 10]), matrix: translation(10, 10, 5) },
    { name: "B", mesh: makeBox([20, 20, 20]), matrix: translation(60, 60, 10) },
    { name: "C", mesh: makeBox([10, 10, 10]), matrix: translation(30, 10, 5) },
  ]);
}

beforeEach(() => {
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
  s().newProject();
  useUi.setState({ toasts: [], viewTool: null });
  useFit.setState({ first: null });
});

describe("match a reference part", () => {
  it("turns one direction onto another for any pair, straight back included, without stretching", () => {
    const dirs: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0.6, 0.8, 0], [0.36, 0.48, 0.8], [-0.36, -0.48, -0.8]];
    for (const a of dirs)
      for (const b of dirs) {
        const m = turnTo(a, b, [3, 4, 5]);
        const tip = transformPoint(m, [3 + a[0], 4 + a[1], 5 + a[2]]);
        [3 + b[0], 4 + b[1], 5 + b[2]].forEach((v, k) => expect(tip[k]).toBeCloseTo(v, 12));
        expect(det3(m)).toBeCloseTo(1, 12);
        expect(transformPoint(m, [3, 4, 5]).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([3, 4, 5]);
      }
  });

  it("faces them the same way, against each other, or on each other", () => {
    const from = { point: [0, 0, 0] as Vec3, normal: [0, 0, 1] as Vec3 };
    const to = { point: [5, 6, 7] as Vec3, normal: [1, 0, 0] as Vec3 };
    const facing = (m: number[]) => transformPoint(m, [0, 0, 1]).map((v, k) => Math.round(v - transformPoint(m, [0, 0, 0])[k]) + 0);
    expect(facing(matchMove("parallel", from, to))).toEqual([1, 0, 0]);
    expect(facing(matchMove("opposite", from, to))).toEqual([-1, 0, 0]);
    expect(facing(matchMove("stack", from, to))).toEqual([-1, 0, 0]);
    expect(transformPoint(matchMove("stack", from, to), [0, 0, 0])).toEqual([5, 6, 7]);
    expect(transformPoint(matchMove("opposite", from, to), [0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("puts the selection's face on the reference with two clicks, in one undo step", () => {
    const [a, b, c] = parts();
    s().select([a, c]);
    startMatch("stack");
    expect(useUi.getState().viewTool).toBe("match-stack");
    // A's side, onto B's top: both selected parts turn and move together.
    matchClick("stack", { partId: a, point: [15, 10, 5], normal: [1, 0, 0] });
    matchClick("stack", { partId: c, point: [35, 10, 5], normal: [1, 0, 0] });
    expect(lastToast()).toBe("Click a face of a part that does not move.");
    matchClick("stack", { partId: b, point: [60, 60, 20], normal: [0, 0, 1] });
    expect(useUi.getState().viewTool).toBeNull();
    expect(box(0)).toEqual([[55, 55, 20], [65, 65, 30]]);
    // C was 20 mm further along the clicked side: after the turn it is 20 mm below A.
    expect(box(2)).toEqual([[55, 55, 0], [65, 65, 10]]);
    expect(box(1)).toEqual([[50, 50, 0], [70, 70, 20]]);
    s().undo();
    expect(box(0)).toEqual([[5, 5, 0], [15, 15, 10]]);
  });

  it("moves only the clicked part when it is not selected, and never a locked one", () => {
    const [a, b, c] = parts();
    s().select([c]);
    startMatch("parallel");
    s().setPartLocked(a, true);
    matchClick("parallel", { partId: a, point: [15, 10, 5], normal: [1, 0, 0] });
    expect(useFit.getState().first).toBeNull();
    matchClick("parallel", { partId: b, point: [60, 60, 20], normal: [0, 0, 1] });
    expect(useFit.getState().first?.ids).toEqual([b]);
  });
});

describe("units and the front-left corner", () => {
  it("converts inches to millimetres and back, the parts as one thing on their floor", () => {
    const [a, , c] = parts();
    s().select([a, c]);
    convertUnits("inch");
    const wide = 30 * 25.4;
    expect(box(0)[0]).toEqual([20 - wide / 2, 10 - 127, 0]);
    expect(box(2)[1]).toEqual([20 + wide / 2, 10 + 127, 254]);
    convertUnits("mm");
    expect(box(0)).toEqual([[5, 5, 0], [15, 15, 10]]);
    s().undo();
    s().undo();
    expect(s().parts[0].matrix).toEqual(translation(10, 10, 5));
  });

  it("moves the selection to the corner and keeps its heights", () => {
    const [, b, c] = parts();
    s().select([b, c]);
    s().setPartMatrices(new Map([[c, translation(30, 10, 25)]]), "Lift");
    moveFrontLeft();
    expect(box(2)).toEqual([[0, 0, 20], [10, 10, 30]]);
    expect(box(1)).toEqual([[25, 45, 0], [45, 65, 20]]);
    moveFrontLeft();
    expect(lastToast()).toBe("The parts are already in place.");
  });
});
