// An analysis's results as tables: the right panel shows them, Copy and Export to CSV write the same cells. Pure: no
// React, three or Tauri. Volumes and areas are formatted as the Information panel formats them, so the numbers agree.
import { formatCount, formatFixed2, formatFixed3 } from "../info";
import type { Vec3 } from "../store";
import { KIND_LABELS, type PartAnalysis, type SkinTotals, type Spread } from "./types";
import { inEnglish, msg, t } from "../texts";

/** One table of results: a header row, then rows whose first cell names the quantity. */
export interface ResultTable {
  columns: string[];
  rows: string[][];
}

const AXES = ["X", "Y", "Z"];
const yesNo = (v: boolean) => (v ? msg("Yes") : msg("No"));
const mm = (v: number) => formatFixed2(v);
const cm3 = (mm3: number) => formatFixed3(mm3 / 1000);
const cm2 = (mm2: number) => formatFixed3(mm2 / 100);
const degrees = (v: number) => formatFixed2(v);
const vec = (label: string, v: Vec3, f: (n: number) => string = mm) => [label, ...v.map(f)];

/** What a cell says when its value could not be measured, and why. */
export const NOT_MEASURABLE = {
  open: msg("not measurable, surface is open"),
  empty: msg("not measurable, no triangles"),
  noEdges: msg("not measurable, no edges"),
  skinOff: msg("not analysed, turned off in the settings"),
  noWall: msg("not measurable, no surface behind any triangle"),
  stopped: msg("not measured, the search stopped early"),
} as const;

function spreadRow(label: string, s: Spread, f: (n: number) => string, missing: string | null): string[] {
  if (missing !== null) return [label, missing, "", "", ""];
  return [label, f(s.min), f(s.max), f(s.average), f(s.deviation)];
}

function skinCells(t: SkinTotals): [string, string, string] {
  if (!t.analyzed) return [NOT_MEASURABLE.skinOff, "", ""];
  return [degrees(t.angle), cm2(t.area), formatCount(t.components)];
}

export function resultTables(a: PartAnalysis): ResultTable[] {
  switch (a.kind) {
    case "standard": {
      const r = a.result;
      const edgeless = r.triangles === 0 ? NOT_MEASURABLE.empty : r.edges === 0 ? NOT_MEASURABLE.noEdges : null;
      return [
        { columns: [msg("Position (mm)"), ...AXES], rows: [vec(msg("Minimum"), r.min), vec(msg("Maximum"), r.max), vec(msg("Size"), r.size)] },
        {
          columns: [msg("Quantity"), msg("Value")],
          rows: [
            [msg("Volume (cm³)"), r.volumeValid ? cm3(r.volume) : NOT_MEASURABLE.open],
            [msg("Area (cm²)"), cm2(r.area)],
            [msg("Points"), formatCount(r.points)],
            [msg("Triangles"), formatCount(r.triangles)],
            [msg("Edges"), formatCount(r.edges)],
            [msg("Shells"), formatCount(r.shells)],
            [msg("Holes"), formatCount(r.holes)],
            [msg("Boundary edges"), formatCount(r.boundaryEdges)],
            [msg("Boundary length (mm)"), mm(r.boundaryLength)],
            [msg("Flipped triangles"), formatCount(r.flippedTriangles)],
            [msg("Bad edges"), formatCount(r.badEdges)],
            [msg("Surface is closed"), yesNo(r.closed)],
            [msg("Surface is orientable"), yesNo(r.orientable)],
          ],
        },
        {
          columns: [msg("Mesh"), msg("Min"), msg("Max"), msg("Avg"), msg("Dev")],
          rows: [
            spreadRow(msg("Edges per point"), r.edgesPerPoint, formatFixed2, edgeless),
            spreadRow(msg("Triangles per edge"), r.trianglesPerEdge, formatFixed2, edgeless),
            spreadRow(msg("Triangle quality"), r.triangleQuality, formatFixed2, r.triangles === 0 ? NOT_MEASURABLE.empty : null),
            spreadRow(msg("Edge length (mm)"), r.edgeLength, mm, edgeless),
          ],
        },
      ];
    }
    case "gravity": {
      const r = a.result;
      const from: Vec3 = [0, 1, 2].map((k) => r.centre[k] - r.min[k]) as Vec3;
      const share: Vec3 = [0, 1, 2].map((k) => (r.size[k] > 0 ? (from[k] / r.size[k]) * 100 : 50)) as Vec3;
      return [
        {
          columns: ["", ...AXES],
          rows: [
            vec(msg("Centre of gravity (mm)"), r.centre),
            vec(msg("From the box's minimum (mm)"), from),
            vec(msg("Share of the box (%)"), share),
            vec(msg("Box size (mm)"), r.size),
          ],
        },
        { columns: [msg("Quantity"), msg("Value")], rows: [[msg("Volume (cm³)"), cm3(r.volume)]] },
      ];
    }
    case "shadow":
      return [
        {
          columns: [msg("Quantity"), msg("Value")],
          rows: [
            [msg("Shadow area (cm²)"), cm2(a.result.area)],
            [msg("Shadow area (mm²)"), mm(a.result.area)],
          ],
        },
      ];
    case "support": {
      const r = a.result;
      return [
        {
          columns: [msg("Quantity"), msg("Value")],
          rows: [
            [msg("Threshold angle (°)"), degrees(r.angle)],
            [msg("Support volume (cm³)"), cm3(r.volume)],
            [msg("Area needing support (cm²)"), cm2(r.area)],
            [msg("Triangles needing support"), formatCount(r.triangles)],
          ],
        },
      ];
    }
    case "skin": {
      const up = skinCells(a.result.up);
      const down = skinCells(a.result.down);
      return [
        {
          columns: ["", msg("Upskins"), msg("Downskins")],
          rows: [
            [msg("Threshold angle (°)"), up[0], down[0]],
            [msg("Area (cm²)"), up[1], down[1]],
            [msg("Components"), up[2], down[2]],
          ],
        },
      ];
    }
    case "wall": {
      const r = a.result;
      const share = `${r.complete ? "" : "at least "}${formatFixed2(r.thinPercent)}`;
      const tables: ResultTable[] = [
        {
          columns: [msg("Quantity"), msg("Value")],
          rows: [
            [msg("Test"), r.passed ? msg("Passed") : r.decided === false ? msg("Not decided") : msg("Failed")],
            [msg("Wall thickness threshold (mm)"), mm(r.threshold)],
            [msg("Acceptance: thinner surface allowed (%)"), formatFixed2(r.acceptance)],
            [msg("Surface thinner than the threshold (%)"), share],
            [msg("Thinner area (cm²)"), cm2(r.thinArea)],
            [msg("Thinnest wall found (mm)"), r.minThickness === null ? (r.complete ? NOT_MEASURABLE.noWall : NOT_MEASURABLE.stopped) : formatFixed3(r.minThickness)],
            ...(r.unmeasured > 0 ? [[msg("Triangles with nothing behind them"), formatCount(r.unmeasured)]] : []),
          ],
        },
      ];
      if (r.minFrom) tables.push({ columns: [msg("Thinnest wall at (mm)"), ...AXES], rows: [vec(msg("Surface point"), r.minFrom)] });
      return tables;
    }
    case "removability": {
      const r = a.result;
      return [
        {
          columns: [msg("Quantity"), msg("Value")],
          rows: [
            [msg("Minimum distance between items (mm)"), mm(r.minDistance ?? 0)],
            [msg("Lifts out straight up"), r.removable ? msg("Yes") : msg("No")],
            [msg("Bodies"), formatCount(r.bodies)],
            [msg("Trapped bodies"), formatCount(r.trappedBodies)],
            [msg("Trapped surface (cm²)"), cm2(r.trappedArea)],
          ],
        },
      ];
    }
    case "compare": {
      const r = a.result;
      const sides = [
        ...(r.forward ? [{ label: msg("Reference → comparison"), s: r.forward }] : []),
        ...(r.backward ? [{ label: msg("Comparison → reference"), s: r.backward }] : []),
      ];
      const row = (label: string, f: (s: NonNullable<typeof r.forward>) => string) => [label, ...sides.map((x) => f(x.s))];
      const tables: ResultTable[] = [
        {
          columns: [msg("Distances (mm)"), ...sides.map((x) => x.label)],
          rows: [
            row(msg("Largest above"), (s) => formatFixed3(s.maxPositive)),
            row(msg("Largest below"), (s) => formatFixed3(s.maxNegative)),
            row(msg("Average (signed)"), (s) => formatFixed3(s.averageSigned)),
            row(msg("Largest (unsigned)"), (s) => formatFixed3(s.maxUnsigned)),
            row(msg("Average (unsigned)"), (s) => formatFixed3(s.averageUnsigned)),
            row(msg("Points compared"), (s) => formatCount(s.points)),
          ],
        },
      ];
      if (r.fit) {
        tables.push({
          columns: [msg("Alignment"), msg("Value")],
          rows: [
            [msg("Comparison turned by (°)"), formatFixed2(r.fit.angle)],
            [msg("Remaining fit error (mm)"), formatFixed3(r.fit.rms)],
          ],
        });
        tables.push({ columns: [msg("Then moved by (mm)"), ...AXES], rows: [vec(msg("Offset"), r.fit.translation)] });
      }
      const probes = a.probes ?? [];
      if (probes.length > 0) {
        tables.push({
          columns: [msg("Measure points"), "X", "Y", "Z", msg("Distance (mm)")],
          rows: probes.map((p, i) => [t("Point {number}", { number: i + 1 }), ...p.point.map(mm), formatFixed3(p.value)]),
        });
      }
      return tables;
    }
  }
}

/** Every cell Copy and Export to CSV write: the part and the analysis, then each table after an empty row. */
export function resultCells(a: PartAnalysis, partName: string): string[][] {
  const cells: string[][] = [
    [msg("Part"), partName],
    [msg("Analysis"), KIND_LABELS[a.kind]],
  ];
  for (const table of inEnglish(() => resultTables(a))) cells.push([], table.columns, ...table.rows);
  return cells;
}
