import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readPartExtras, writePartExtras } from "../io/extras";
import { rowCount, rowsInRange } from "../layout/PartsTree";
import { primeMeshCaches } from "../meshCache";
import { primeCheck } from "../repair/badges";
import { useStore, type MeshData, type NewPart, type Part } from "../store";
import { wallClock } from "../testLimits";
import { DEFAULT_PATTERN, patternNames, patternProblem } from "./names";
import { RenamePatternDialog, SelectByPropertyDialog } from "./OrderDialogs";
import { matching, NO_RULES } from "./rules";
import { freshGroupName, groupNames, groupSelected, hueColour, randomColours, renameByPattern, renameGroup, setDisplayColour, treeOrder, ungroupSelected } from "./session";

vi.mock("../viewport/api", () => ({ viewport: {}, registerViewport: vi.fn() }));

const at = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
/** A tetrahedron with legs of `size` mm. */
function mesh(size: number, shells = 1, damaged = false): MeshData {
  const m = { positions: new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]) };
  primeMeshCaches(m, { stats: { triangles: 4, vertices: 4, bounds: { min: [0, 0, 0], max: [size, size, size] }, volume: size ** 3 / 6, area: 1, shells, openEdges: 0, nonManifoldEdges: 0 } as never });
  primeCheck(m, { closed: !damaged, oriented: true, holes: damaged ? 1 : 0, borderEdges: damaged ? 3 : 0, nonManifoldEdges: 0, invertedTriangles: 0 });
  return m;
}
const part = (name: string, m = mesh(10), x = 0): NewPart => ({ name, mesh: m, matrix: at(x) });
const s = () => useStore.getState();
const names = (list: readonly Part[]) => list.map((p) => p.name);

beforeEach(() => {
  s().newProject();
});

describe("groups", () => {
  it("list a group's parts together where its first part is, as one undo step", () => {
    const [a, , c, d] = s().addParts(["a", "b", "c", "d"].map((n) => part(n)));
    s().select([a, c]);
    groupSelected(" Hull ");
    expect(names(treeOrder(s().parts))).toEqual(["a", "c", "b", "d"]);
    // The parts themselves keep their order, which exports and the project file follow.
    expect(names(s().parts)).toEqual(["a", "b", "c", "d"]);
    s().select([d]);
    groupSelected("Deck");
    expect(groupNames(s().parts)).toEqual(["Hull", "Deck"]);
    renameGroup("Deck", "Hull");
    expect(names(treeOrder(s().parts))).toEqual(["a", "c", "d", "b"]);
    s().undo();
    s().undo();
    expect(groupNames(s().parts)).toEqual(["Hull"]);
    s().undo();
    expect(groupNames(s().parts)).toEqual([]);
    s().redo();
    s().select([a]);
    ungroupSelected();
    expect(s().parts.map((p) => p.group ?? "")).toEqual(["", "", "Hull", ""]);
  });

  it("stay with copies, with what an edit makes, and through a save", () => {
    const [a] = s().addParts([part("a")]);
    groupSelected("Hull");
    s().duplicateParts([a]);
    s().select([a]);
    s().copySelected();
    s().pasteClipboard();
    expect(s().parts.map((p) => p.group)).toEqual(["Hull", "Hull", "Hull"]);
    s().replaceParts([{ remove: [a], add: [part("a1"), part("a2")] }], "Cut");
    expect(s().parts.map((p) => p.group)).toEqual(["Hull", "Hull", "Hull", "Hull"]);
    expect(readPartExtras(writePartExtras(s().parts[0])).group).toBe("Hull");
  });

  it("take a row each, and a folded one hides its parts' rows", () => {
    const heads = [true, false, false, true];
    const open = { heads, hidden: [false, false, false, false] };
    const folded = { heads, hidden: [true, true, false, false] };
    const kinds = (g: typeof open) => rowsInRange(4, -1, 0, 99, [0, 1, 0, 0], null, [], [], g).map((r) => `${r.kind}${r.index}`);
    expect(kinds(open)).toEqual(["group0", "part0", "part1", "measurement1", "part2", "group3", "part3"]);
    expect(kinds(folded)).toEqual(["group0", "part2", "group3", "part3"]);
    for (const g of [open, folded]) expect(rowCount(4, -1, [0, 1, 0, 0], null, [], [], g)).toBe(kinds(g).length);
  });

  it("offers a name no group has", () => {
    s().addParts([{ ...part("a"), group: "Group 1" }]);
    expect(freshGroupName(s().parts)).toBe("Group 2");
  });
});

describe("rename by pattern", () => {
  it("fills in the number, the old name, the group and the size", () => {
    s().addParts([{ ...part("mast_old"), group: "Rig" }, part("boom_old", mesh(12.5))]);
    const make = (p: Partial<typeof DEFAULT_PATTERN>) => patternNames(s().parts, { ...DEFAULT_PATTERN, ...p });
    expect(make({ pattern: "K7 {nnn} {name}", start: 9, find: "_old" })).toEqual(["K7 009 mast", "K7 010 boom"]);
    expect(make({ pattern: "{group}-{n} {size}" })).toEqual(["Rig-1 10x10x10", "-2 12.5x12.5x12.5"]);
    expect(make({ pattern: "{group}" })).toEqual(["Rig", "boom_old"]);
  });

  it("says what is wrong with a pattern", () => {
    expect(patternProblem(DEFAULT_PATTERN)).toBeNull();
    expect(patternProblem({ ...DEFAULT_PATTERN, pattern: " " })).toBeTruthy();
    expect(patternProblem({ ...DEFAULT_PATTERN, pattern: "{colour}" })).toContain("{colour}");
    expect(patternProblem({ ...DEFAULT_PATTERN, start: NaN })).toBeTruthy();
  });

  it("numbers the parts as the tree lists them, in one undo step", () => {
    const ids = s().addParts(["a", "b", "c"].map((n) => part(n)));
    s().select([ids[0], ids[2]]);
    groupSelected("G");
    s().select(ids);
    renameByPattern({ ...DEFAULT_PATTERN, pattern: "P{nn}" });
    expect(names(s().parts)).toEqual(["P01", "P03", "P02"]);
    s().undo();
    expect(names(s().parts)).toEqual(["a", "b", "c"]);
  });
});

describe("select by property", () => {
  beforeEach(() => {
    s().addParts([
      { ...part("Hull 1", mesh(100)), group: "Hull" },
      part("Hull 2", mesh(50, 3)),
      part("Gun (left)", mesh(5, 1, true)),
    ]);
  });
  const found = (rules: Partial<typeof NO_RULES>) => names(matching(s().parts, { ...NO_RULES, ...rules }));

  it("finds parts by each rule, and by several at once", () => {
    expect(found({ name: "hull" })).toEqual(["Hull 1", "Hull 2"]);
    expect(found({ name: "*(left)" })).toEqual(["Gun (left)"]);
    expect(found({ size: [50, 100] })).toEqual(["Hull 1", "Hull 2"]);
    expect(found({ size: [null, 49.99] })).toEqual(["Gun (left)"]);
    expect(found({ volume: [100000, null] })).toEqual(["Hull 1"]);
    expect(found({ shells: [2, null] })).toEqual(["Hull 2"]);
    expect(found({ damage: "damaged" })).toEqual(["Gun (left)"]);
    expect(found({ damage: "fine" })).toEqual(["Hull 1", "Hull 2"]);
    expect(found({ group: "Hull" })).toEqual(["Hull 1"]);
    expect(found({ group: "" })).toEqual(["Hull 2", "Gun (left)"]);
    expect(found({ name: "hull", shells: [1, 1] })).toEqual(["Hull 1"]);
  });

  it("measures the part as it stands, so scaling counts", () => {
    const p = s().parts[2];
    s().setPartMatrices(new Map([[p.id, [10, 0, 0, 0, 0, 10, 0, 0, 0, 0, 10, 0, 0, 0, 0, 1]]]), "Scale");
    expect(found({ size: [50, 50] })).toEqual(["Hull 2", "Gun (left)"]);
    expect(found({ volume: [20000, 21000] })).toEqual(["Hull 2", "Gun (left)"]);
  });
});

describe("colours", () => {
  it("give every part its own, only the selected ones when some are, as one undo step", () => {
    const ids = s().addParts(Array.from({ length: 300 }, (_, i) => part(`p${i}`)));
    s().clearSelection();
    const before = s().parts.map((p) => p.color);
    randomColours(() => 0.25);
    expect(new Set(s().parts.map((p) => p.color)).size).toBeGreaterThan(200);
    expect(s().parts.every((p) => /^#[0-9a-f]{6}$/.test(p.color))).toBe(true);
    s().undo();
    expect(s().parts.map((p) => p.color)).toEqual(before);
    s().select([ids[4]]);
    setDisplayColour("#123456");
    expect(s().parts.filter((p) => p.color === "#123456")).toHaveLength(1);
    randomColours();
    expect(s().parts.filter((p, i) => p.color !== before[i])).toHaveLength(1);
  });

  it("switch off colours from the file, which would cover them", () => {
    s().addParts([{ ...part("a"), colors: new Uint8Array(12).fill(9) as never }, part("b")]);
    setDisplayColour("#123456");
    expect(s().parts.map((p) => p.showColours)).toEqual([false, undefined]);
  });

  it("go round the colour circle", () => {
    expect([0, 1 / 3, 2 / 3].map(hueColour).map((c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)).indexOf(Math.max(...[1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)))))).toEqual([0, 1, 2]);
  });
});

it("draws its windows", () => {
  s().addParts([part("a"), part("b")]);
  expect(renderToStaticMarkup(<RenamePatternDialog onClose={() => {}} />)).toContain("New names");
  expect(renderToStaticMarkup(<SelectByPropertyDialog onClose={() => {}} />)).toContain("Longest side (mm)");
});

it("stays quick on a kit of 300 parts", () => {
  const parts = Array.from({ length: 300 }, (_, i) => part(`p${i}`, mesh(10 + i)));
  const took: Record<string, number> = {};
  const time = (what: string, work: () => void) => {
    const t = performance.now();
    work();
    took[what] = Math.round((performance.now() - t) * 10) / 10;
  };
  s().addParts(parts);
  time("select by rule", () => s().select(matching(s().parts, { ...NO_RULES, name: "p", size: [100, 400], damage: "fine" }).map((p) => p.id)));
  time("rename", () => renameByPattern({ ...DEFAULT_PATTERN, pattern: "K {nnn} {size}" }));
  time("group", () => groupSelected("Big"));
  time("tree order", () => treeOrder(s().parts));
  time("colours", () => randomColours());
  console.log("300 parts, ms:", JSON.stringify(took));
  for (const ms of Object.values(took)) expect(ms).toBeLessThan(wallClock(100));
});
