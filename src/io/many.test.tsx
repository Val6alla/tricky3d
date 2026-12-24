// Many files at once: a file as separate parts, and one file per part named by a pattern.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { IDENTITY, makeBox } from "../mesh";
import { ExportManyDialog } from "../order/OrderDialogs";
import { DEFAULT_PATTERN, patternNames } from "../order/names";
import type { ExportOptions, NewPart, Part } from "../store";
import { exportedMessage, exportParts, importFile, separatePieces, type ExportEnv, type ImportEnv } from "./files";
import type { AnalyzedMesh, EachResult, LoadedMesh } from "./ipc";

vi.mock("../viewport/api", () => ({ viewport: {}, registerViewport: vi.fn() }));

const loaded = (name: string, more: Partial<LoadedMesh> = {}): LoadedMesh => ({ name, matrix: null, mesh: makeBox([1, 1, 1]), stats: null, edges: null, ...more });
const piece = (size: number): AnalyzedMesh => ({ mesh: makeBox([size, size, size]), stats: {} as never, edges: new Float32Array() });

describe("a file as separate parts", () => {
  it("makes a part of each object and each separate piece, and keeps coloured objects whole", async () => {
    const colours = loaded("flag", { triangleColors: new Uint8Array(36), stats: { shells: 2 } as never });
    const split = vi.fn(async () => [{ count: 2, shells: [piece(3), piece(2)] }, { count: 1, shells: [] }]);
    const { meshes, whole } = await separatePieces([loaded("guns"), colours, loaded("hull")], split);
    expect(meshes.map((m) => m.name)).toEqual(["guns 1", "guns 2", "flag", "hull"]);
    expect(meshes.map((m) => m.matrix)).toEqual([null, null, null, null]);
    expect(whole).toEqual(["flag"]);
    expect(split.mock.calls[0]).toHaveLength(1);
  });

  function env(pieces: ImportEnv["pieces"]) {
    const added: NewPart[][] = [];
    return {
      added,
      read: async () => ({ format: "stl", meshes: [loaded("kit")], warnings: [], objectCount: 1, splittable: false }) as never,
      askObjects: async () => null,
      askScale: async () => false,
      askPlace: async () => false,
      platform: () => [200, 200, 200] as [number, number, number],
      current: () => true,
      add: (parts: NewPart[]) => void added.push(parts),
      warn: () => {},
      pieces,
    };
  }

  it("adds all of them as one undo step, and nothing when cancelled", async () => {
    const both = env(async (_name, [m]) => [{ ...m, name: "kit 1" }, { ...m, name: "kit 2" }]);
    expect(await importFile("/m/kit.stl", both)).toBe("added");
    expect(both.added.map((step) => step.map((p) => p.name))).toEqual([["kit 1", "kit 2"]]);
    const none = env(async () => null);
    expect(await importFile("/m/kit.stl", none)).toBe("skipped");
    expect(none.added).toEqual([]);
  });
});

describe("many parts at once", () => {
  const part = (name: string): Part => ({ id: name, name, mesh: makeBox([1, 1, 1]), matrix: [...IDENTITY], color: "#a9b1bc", visible: true, transparent: false, locked: false });
  const parts = [part("bow"), part("stern")];
  const options: ExportOptions = { type: "stl", stl: "binary", parts: "per-part" };

  it("writes a file per part with the pattern's names, and says how far it came when stopped", async () => {
    const names = patternNames(parts, { ...DEFAULT_PATTERN, pattern: "K7-{nn} {name}" });
    const written: string[] = [];
    const env: ExportEnv = {
      askOptions: async (_n, last) => last,
      remember: () => {},
      pick: async (r) => ({ path: r.defaultPath, format: r.format }),
      writeOne: async () => {},
      writeEach: async (_path, _format, _replace, list): Promise<EachResult> => {
        written.push(...list.map((p) => p.name));
        return { written: ["K7-01 bow.stl"], existing: [], stopped: true };
      },
      askReplace: async () => true,
    };
    const done = await exportParts(parts.map((p, i) => ({ ...p, name: names[i] })), { options, projectName: "Kit", lastFolder: "/out" }, env);
    expect(written).toEqual(["K7-01 bow", "K7-02 stern"]);
    expect(done).toEqual({ folder: "/out/", files: ["K7-01 bow.stl"], stopped: true });
    expect(exportedMessage(2, done!)).toBe("Export stopped. 1 file was written to /out.");
  });

  it("shows the files' names in its window", () => {
    const html = renderToStaticMarkup(<ExportManyDialog parts={parts} options={options} resolve={() => {}} onClose={() => {}} />);
    expect(html).toContain("Export 2 parts, one file each");
    expect(html).toContain("stern");
  });
});
