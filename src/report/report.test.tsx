import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ exportReport: vi.fn(), exportPicture: vi.fn(), pick: vi.fn(), stats: vi.fn(), pictures: vi.fn(), snapshot: vi.fn() }));
vi.mock("./ipc", () => ({ exportReport: io.exportReport, exportPicture: io.exportPicture }));
vi.mock("../io/ipc", async (original) => ({ ...(await original<object>()), pickSaveFile: io.pick }));
vi.mock("../stats/ipc", async (original) => ({ ...(await original<object>()), fetchPlatformStats: io.stats }));
vi.mock("../viewport/api", () => ({ viewport: { partPictures: io.pictures, snapshot: io.snapshot } }));

import { makeBox, translation } from "../mesh";
import { CANCELLED } from "../repair/ipc";
import { useStore } from "../store";
import { useUi } from "../ui";
import type { Report } from "./ipc";
import { largest, layerCells, layersVolume, outline, ticks } from "./layers";
import { LayersDialog, LayersResult, ReportDialog } from "./ReportDialogs";
import { copyScreenshot, runReport, saveScreenshot } from "./session";

const s = () => useStore.getState();
const lastToast = () => useUi.getState().toasts[useUi.getState().toasts.length - 1]?.message;
const measured = (volume: number | null) => ({ triangles: 12, volume, min: [0, 0, 0], max: [10, 20, 30], closed: volume !== null, oriented: true });

beforeEach(() => {
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
  for (const f of Object.values(io)) f.mockReset();
  s().newProject();
  useUi.setState({ toasts: [], dialog: null, tasks: [] });
  s().addParts([
    { name: "Mast", mesh: makeBox([10, 20, 30]), matrix: translation(0, 0, 0) },
    { name: "Deck", mesh: makeBox([10, 20, 30]), matrix: translation(0, 0, 0), group: "Hull" },
  ]);
  io.pick.mockResolvedValue("C:\\out\\kit.pdf");
  io.pictures.mockImplementation((groups: string[][]) => groups.map((g) => `data:image/jpeg;base64,P${g.length}`));
});

describe("Generate report", () => {
  it("lists the parts in tree order with their numbers and pictures, and changes nothing", async () => {
    io.stats.mockImplementation((parts: { name: string }[]) => Promise.resolve({ parts: parts.map((p) => measured(p.name === "Mast" ? null : 6000)) }));
    const before = s().parts;
    expect(await runReport({ title: "Order 7", selected: false, pictures: true })).toBe(true);
    const [path, report] = io.exportReport.mock.calls[0] as [string, Report];
    expect(path).toBe("C:\\out\\kit.pdf");
    expect(report.title).toBe("Order 7");
    expect(report.lines[1]).toBe("2 parts, 6.00 cm³ without 1 part that is not closed");
    expect(report.picture).toBe("P2");
    const deck = report.rows.find((r) => r.name === "Deck");
    expect(deck).toEqual({ picture: "P1", name: "Deck", group: "Hull", cells: ["10.00 × 20.00 × 30.00", "6.000", "12", "Sound"] });
    expect(report.rows.find((r) => r.name === "Mast")?.cells.slice(1)).toEqual(["—", "12", "Repair"]);
    expect(s().parts).toBe(before);
    expect(useUi.getState().tasks).toEqual([]);
  });

  it("takes only the selected parts, keeps a picked .html, and writes nothing when cancelled", async () => {
    io.stats.mockResolvedValue({ parts: [measured(6000)] });
    io.pick.mockResolvedValue("C:\\out\\kit.html");
    s().select([s().parts[0].id]);
    await runReport({ title: "", selected: true, pictures: false });
    expect(io.exportReport.mock.calls[0][0]).toBe("C:\\out\\kit.html");
    expect(io.exportReport.mock.calls[0][1].rows).toHaveLength(1);
    expect(io.pictures).not.toHaveBeenCalled();
    io.exportReport.mockClear();
    io.stats.mockRejectedValue(CANCELLED);
    expect(await runReport({ title: "", selected: true, pictures: false })).toBe(false);
    expect(io.exportReport).not.toHaveBeenCalled();
    expect(lastToast()).toContain("cancelled");
  });
});

it("saves and copies the view as a picture", async () => {
  io.snapshot.mockReturnValue({ toDataURL: () => "data:image/png;base64,AAAA", toBlob: (done: (b: Blob) => void) => done(new Blob(["x"])) });
  io.pick.mockResolvedValue("C:\\out\\view");
  await saveScreenshot();
  expect(io.exportPicture).toHaveBeenCalledWith("C:\\out\\view.png", "AAAA");
  const write = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { write } });
  vi.stubGlobal("ClipboardItem", class { constructor(public data: object) {} });
  await copyScreenshot();
  expect(write).toHaveBeenCalledTimes(1);
  expect(lastToast()).toContain("Copied");
  io.snapshot.mockReturnValue(null);
  await copyScreenshot();
  expect(lastToast()).toContain("not on screen");
});

describe("Slice analysis", () => {
  const layers = { from: 2, height: 0.5, areas: [100, 100, 400, 50] };

  it("reads the largest layer and the volume, and lists every layer for a table", () => {
    expect([largest(layers), layersVolume(layers)]).toEqual([2, 325]);
    expect(layerCells(layers)[3]).toEqual(["3", "3.000", "3.500", "400.000"]);
  });

  it("keeps a single wide layer among thousands", () => {
    const areas = Array.from({ length: 5000 }, (_, i) => (i === 3333 ? 900 : 10));
    const line = outline(areas, 1000, 300);
    expect(line.length).toBeLessThanOrEqual(600);
    expect(Math.max(...line.map((p) => p[1]))).toBe(0.9);
    expect(line.every((p, i) => i === 0 || p[0] > line[i - 1][0])).toBe(true);
  });

  it("steps in round numbers", () => {
    expect(ticks(4, 4)).toEqual([0, 1, 2, 3, 4]);
    expect(ticks(0.37, 4)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
    expect(ticks(1234, 4)).toEqual([0, 500, 1000, 1500]);
  });

  it("draws its windows", () => {
    const html = renderToStaticMarkup(<LayersResult reply={{ layers, leftOut: ['"Mast" has 1 hole'] }} />);
    expect(html).toContain("4.00 cm²");
    expect(html).toContain("Not counted: &quot;Mast&quot; has 1 hole");
    expect(renderToStaticMarkup(<LayersDialog onClose={() => {}} />)).toContain("Layer height");
    expect(renderToStaticMarkup(<ReportDialog onClose={() => {}} />)).toContain("With pictures");
  });
});
