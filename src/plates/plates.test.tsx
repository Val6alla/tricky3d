import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ viewport: { zoomTo: vi.fn(), watchClipping: vi.fn() } }));
const ipc = vi.hoisted(() => ({ runArrange: vi.fn() }));
vi.mock("../viewport/api", () => api);
vi.mock("../arrange/ipc", () => ipc);

import { packTargets } from "../arrange/pack";
import { inTheWay } from "../arrange/session";
import { projectOut, projectPart } from "../io/files";
import { readPlates } from "../io/extras";
import { boundsOf, makeBox, translation } from "../mesh";
import { treeOrder } from "../order/session";
import { isDirty, savedNow, targetIds, useStore, type NewPart } from "../store";
import { useUi } from "../ui";
import { PlateBar, PlatesDialog, ZoneDialog } from "./PlateDialogs";
import { addPlate, autoArrange, moveToPlate, removePlate, renamePlate, showPlate } from "./session";
import { addZone, isZoneSelection, toggleZones } from "./zones";

const s = () => useStore.getState();
const labels = () => s().history.past.map((e) => e.label);
const names = () => s().parts.map((p) => p.name);
const said = () => useUi.getState().toasts.map((t) => t.message).join("\n");
const box = (name: string, more: Partial<NewPart> = {}): NewPart => ({ name, mesh: makeBox([10, 10, 10]), matrix: translation(50, 50, 5), ...more });
/** Rust's answer: `room` of the parts asked about fit, the rest go beside the platform. */
const answers = (room: number) =>
  ipc.runArrange.mockImplementation(async (_action: string, _settings: unknown, parts: { target: boolean }[]) => {
    const n = parts.filter((p) => p.target).length;
    return { matrices: Array.from({ length: n }, (_, i) => translation(i < room ? 10 + 20 * i : 300, 10, 5)), fits: Array.from({ length: n }, (_, i) => i < room), height: 10, density: 0.1 };
  });

beforeEach(() => {
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
  ipc.runArrange.mockReset();
  s().newProject();
  s().setView({ showZones: true });
  useUi.setState({ toasts: [], dialog: null, tasks: [] });
});
afterEach(() => vi.unstubAllGlobals());

describe("no-build zones", () => {
  it("turn several parts into zones and back, one undo step each", () => {
    const ids = s().addParts([box("a"), box("b"), box("c")]);
    s().select(ids.slice(0, 2));
    toggleZones();
    expect(s().parts.map((p) => !!p.zone)).toEqual([true, true, false]);
    expect(isZoneSelection(s())).toBe(true);
    s().undo();
    expect(s().parts.some((p) => p.zone)).toBe(false);
    s().redo();
    toggleZones();
    expect(s().parts.some((p) => p.zone)).toBe(false);
    expect(labels()).toEqual(["Add parts", "Set to no-build zone", "Turn back into parts"]);
  });

  it("are never packed and are in the way, unless they are hidden", () => {
    s().addParts([box("a"), box("z", { zone: true })]);
    const { targets, others } = packTargets(inTheWay(s()), [], false);
    expect([targets, others].map((l) => l.map((p) => p.name))).toEqual([["a"], ["z"]]);
    s().setView({ showZones: false });
    expect(packTargets(inTheWay(s()), [], false).others).toEqual([]);
    // Nothing hidden gets selected.
    s().select(s().parts.map((p) => p.id));
    expect(s().selection).toHaveLength(1);
  });

  it("stay out of the default targets, are listed last, and are copied, cut and saved as zones", () => {
    const [z] = s().addParts([box("z", { zone: true }), box("a", { group: "g" })]);
    expect(targetIds({ ...s(), selection: [] })).toHaveLength(1);
    expect(treeOrder(s().parts).map((p) => p.name)).toEqual(["a", "z"]);
    const [copy] = s().duplicateParts([z]);
    expect(s().parts.find((p) => p.id === copy)?.zone).toBe(true);
    const cut = s().replaceParts([{ remove: [z], add: [box("z1"), box("z2")] }], "Cut");
    expect(s().parts.filter((p) => cut.includes(p.id)).map((p) => p.zone)).toEqual([true, true]);
    const back = projectOut(s()).meshes.map((m) => projectPart({ ...m, stats: null, edges: null }));
    expect(back.map((p) => !!p.zone)).toEqual(s().parts.map((p) => !!p.zone));
  });

  it("are added as a box exactly where asked", () => {
    const id = addZone([10, 20], [30, 40, 50]);
    const part = s().parts.find((p) => p.id === id)!;
    expect(part.zone).toBe(true);
    const b = boundsOf(part.mesh, part.matrix)!;
    expect([b.min, b.max]).toEqual([[10, 20, 0], [40, 60, 50]]);
    addZone([0, 0], [1, 1, 1]);
    expect(names()).toEqual(["No-build zone 1", "No-build zone 2"]);
  });
});

describe("platforms", () => {
  it("keep their own parts, and showing one is no undo step", async () => {
    s().addParts([box("a")]);
    const first = s().plate;
    await addPlate();
    expect(names()).toEqual([]);
    s().addParts([box("b")]);
    const second = s().plate;
    await showPlate(first);
    expect(names()).toEqual(["a"]);
    expect(labels()).toEqual(["Add parts", "Add platform", "Add parts"]);
    // Undo goes back to where the change was made.
    s().undo();
    expect([s().plate, names()]).toEqual([second, []]);
    s().undo();
    expect([s().plates.length, names()]).toEqual([1, ["a"]]);
    s().redo();
    s().redo();
    expect(names()).toEqual(["b"]);
    await showPlate(first);
    expect(names()).toEqual(["a"]);
  });

  it("take selected parts at the same place, and can be named and removed", async () => {
    const [a] = s().addParts([box("a"), box("b"), box("locked", { locked: true })]);
    const first = s().plate;
    await addPlate();
    const second = s().plate;
    renamePlate(second, " Hulls ");
    await showPlate(first);
    const before = s().parts.find((p) => p.id === a);
    s().select(s().parts.filter((p) => p.name !== "b").map((p) => p.id));
    await moveToPlate(second);
    expect(names()).toEqual(["b", "locked"]);
    await showPlate(second);
    expect(s().parts).toEqual([before]);
    expect(s().plates[1].name).toBe("Hulls");
    await removePlate(second);
    expect([s().plates.length, names()]).toEqual([1, ["b", "locked"]]);
    s().undo();
    expect(names()).toEqual(["a"]);
    await removePlate(first);
    await removePlate(second);
    expect(s().plates).toHaveLength(1);
  });

  it("survive save and open, and count as unsaved changes", async () => {
    s().addParts([box("a")]);
    s().markSaved("/p/kit.3mf", "kit");
    expect(isDirty(s())).toBe(false);
    await addPlate();
    expect(isDirty(s())).toBe(true);
    s().addParts([box("b"), box("z", { zone: true })]);
    renamePlate(s().plate, "Deck");
    s().markSaved("/p/kit.3mf", "kit", savedNow(s()));
    await showPlate(s().plates[0].id);
    expect(isDirty(s())).toBe(false);
    s().renamePart(s().parts[0].id, "a2");
    expect(isDirty(s())).toBe(true);
    await showPlate(s().plates[1].id);
    expect(isDirty(s())).toBe(true);

    const { meshes, extras } = projectOut(s());
    const parts = meshes.map((m) => projectPart({ ...m, stats: null, edges: null }));
    s().loadProject({ name: "kit", path: "/p/kit.3mf", platform: s().platform, parts, ...readPlates(extras) });
    expect([s().plates.map((p) => p.name), names(), isDirty(s())]).toEqual([["Platform 1", "Deck"], ["b", "z"], false]);
    await showPlate(s().plates[0].id);
    expect(names()).toEqual(["a2"]);
  });

  it("read a damaged file as one platform", () => {
    expect(readPlates("{")).toEqual({});
    expect(readPlates('{"plates":["x"]}')).toEqual({});
    expect(readPlates('{"plates":[1,"b"],"plate":9}')).toEqual({ plates: ["Platform 1", "b"], plate: 0 });
  });
});

describe("Auto-arrange", () => {
  it("puts what does not fit onto more platforms with the same zones, as one undo step", async () => {
    s().addParts([...Array.from({ length: 5 }, (_, i) => box(`p${i}`)), box("z", { zone: true }), box("locked", { locked: true })]);
    const before = s().parts;
    answers(2);
    await autoArrange();
    expect(s().plates.map((p) => p.name)).toEqual(["Platform 1", "Platform 2", "Platform 3"]);
    expect(names()).toEqual(["p0", "p1", "z", "locked"]);
    expect(s().parts[1].matrix[12]).toBe(30);
    await showPlate(s().plates[1].id);
    expect(names()).toEqual(["z", "p2", "p3"]);
    expect(new Set([...s().plates.flatMap((p) => p.parts), ...s().parts].map((p) => p.id)).size).toBe(9);
    // The new platforms' runs go round the zone, not the locked part of the first.
    expect(ipc.runArrange.mock.calls.map((c) => (c[2] as { name: string; target: boolean }[]).filter((p) => !p.target).map((p) => p.name))).toEqual([["z", "locked"], ["z"], ["z"]]);
    expect(said()).toContain("Arranged 5 parts on 3 platforms");
    expect(labels()).toEqual(["Add parts", "Auto-arrange"]);
    s().undo();
    expect([s().parts, s().plates.length]).toEqual([before, 1]);
  });

  it("leaves a part too big for any platform beside the first", async () => {
    s().addParts([box("a"), box("huge")]);
    ipc.runArrange.mockImplementation(async (_a: string, _s: unknown, parts: { name: string }[]) => ({ matrices: parts.map(() => translation(300, 0, 0)), fits: parts.map((p) => p.name !== "huge"), height: 10, density: 0.1 }));
    await autoArrange();
    expect(s().plates).toHaveLength(1);
    expect(said()).toContain("Too big to fit, beside the platform: huge.");
  });

  it("changes nothing when it is cancelled on a later platform", async () => {
    s().addParts([box("a"), box("b")]);
    const before = s().parts;
    answers(1);
    const first = ipc.runArrange.getMockImplementation()!;
    let run = 0;
    ipc.runArrange.mockImplementation(async (...args: unknown[]) => {
      if (run++ > 0) throw (await import("../repair/ipc")).CANCELLED;
      return first(...args);
    });
    await autoArrange();
    expect(s().parts).toBe(before);
    expect(s().plates).toHaveLength(1);
  });
});

it("the windows show the platforms and the zone's fields", async () => {
  expect(renderToStaticMarkup(<PlateBar />)).toBe("");
  expect(renderToStaticMarkup(<PlatesDialog onClose={() => {}} />)).toContain("Platform 1");
  expect(renderToStaticMarkup(<ZoneDialog onClose={() => {}} />)).toContain("Height (Z)");
});
