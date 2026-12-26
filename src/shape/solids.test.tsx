import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ runShape: vi.fn() }));
vi.mock("./ipc", () => ipc);

import { makeBox, translation } from "../mesh";
import { useStore } from "../store";
import { useUi } from "../ui";
import { openShapeTool, runBasePlate, runPerforation } from "./session";
import { BasePlateDialog, leastSpacing, PerforationDialog } from "./SolidDialogs";
import type { BasePlateSettings, PerforationSettings } from "./types";

const s = () => useStore.getState();
const lastToast = () => useUi.getState().toasts[useUi.getState().toasts.length - 1]?.message;
const labels = () => s().history.past.map((e) => e.label);
const answer = (name?: string) => ({ pieces: name ? [{ side: "whole", result: { mesh: makeBox([1, 1, 1]), stats: { shells: 1 }, edges: new Float32Array() } }] : [], notes: name ? [] : ["No hole fits."] });

const holes: PerforationSettings = { shape: "round", size: 2, spacing: 5, staggered: true, wall: 1, sides: [[2, 1]], through: false };
const plate: BasePlateSettings = { shape: "rectangle", thickness: 2, margin: 3, join: false, common: true, raise: false };

beforeEach(() => {
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
  ipc.runShape.mockReset();
  s().newProject();
  useUi.setState({ toasts: [], dialog: null, tasks: [] });
  s().addParts([
    { name: "A", mesh: makeBox([10, 10, 10]), matrix: translation(10, 10, 5), group: "Hull" },
    { name: "B", mesh: makeBox([10, 10, 10]), matrix: translation(40, 10, 5) },
    { name: "High", mesh: makeBox([10, 10, 10]), matrix: translation(70, 10, 25) },
  ]);
});

describe("Add perforation", () => {
  it("swaps the parts that got holes in one undo step and says which did not", async () => {
    ipc.runShape.mockResolvedValue([answer("x"), answer(), answer("x")]);
    expect(await runPerforation(holes)).toBe(true);
    expect(ipc.runShape.mock.calls[0][1]).toEqual({ type: "perforation", ...holes });
    expect(s().parts.map((p) => [p.name, p.group])).toEqual([["A", "Hull"], ["B", undefined], ["High", undefined]]);
    expect(lastToast()).toBe("B: No hole fits.");
    expect(labels()).toEqual(["Add parts", "Add perforation"]);
    s().undo();
    expect(s().parts[0].matrix).toEqual(translation(10, 10, 5));
  });

  it("opens only with parts to work on", () => {
    s().clearSelection();
    openShapeTool("perforation");
    expect(useUi.getState().dialog).toBeNull();
    s().select([s().parts[0].id]);
    openShapeTool("perforation");
    expect(useUi.getState().dialog?.kind).toBe("perforation");
  });
});

describe("Generate base plate", () => {
  it("adds a plate of its own and leaves the parts, or raises them by its thickness", async () => {
    ipc.runShape.mockResolvedValue([answer("x")]);
    expect(await runBasePlate(plate)).toBe(true);
    expect(s().parts.map((p) => p.name)).toEqual(["A", "B", "High", "Base plate"]);
    expect(s().parts[0].matrix).toEqual(translation(10, 10, 5));
    s().undo();
    expect(s().parts).toHaveLength(3);
    s().select(s().parts.map((p) => p.id));
    await runBasePlate({ ...plate, raise: true });
    expect(s().parts.slice(0, 3).map((p) => p.matrix[14])).toEqual([7, 7, 27]);
    s().undo();
    expect(s().parts.map((p) => p.matrix[14])).toEqual([5, 5, 25]);
  });

  it("joins the parts that stand on it into one, and names the ones that float above", async () => {
    ipc.runShape.mockResolvedValue([answer("x")]);
    await runBasePlate({ ...plate, join: true });
    expect(ipc.runShape.mock.calls[0][0].map((p: { name: string }) => p.name)).toEqual(["A", "B"]);
    expect(s().parts.map((p) => p.name)).toEqual(["A and 1 more", "High"]);
    expect(lastToast()).toContain("High: higher than the plate");
  });

  it("gives each part a plate of its own when asked", async () => {
    ipc.runShape.mockResolvedValue([answer("x"), answer("x"), answer("x")]);
    await runBasePlate({ ...plate, join: true, common: false });
    expect(s().parts.map((p) => p.name)).toEqual(["A", "B", "High"]);
  });
});

it("draws its windows", () => {
  expect(renderToStaticMarkup(<PerforationDialog onClose={() => {}} />)).toContain("Through the whole part");
  expect(renderToStaticMarkup(<BasePlateDialog onClose={() => {}} />)).toContain("Join it with the parts");
  expect(leastSpacing("round", 4)).toBeCloseTo(4.1);
});
