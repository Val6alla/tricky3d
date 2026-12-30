// Slice analysis: the area of each layer, measured in Rust (src-tauri/src/analysis/layers.rs), and its chart's shape.
import { runAnalysis } from "../analysis/ipc";
import type { PartMesh } from "../io/ipc";
import { msg } from "../texts";

/** `LayerAreas` in src-tauri/src/analysis/layers.rs. */
export interface LayerAreas {
  /** Height the first layer starts at, mm. */
  from: number;
  /** Layer height, mm. */
  height: number;
  /** mm², from the bottom up. */
  areas: number[];
}

export interface LayerReply {
  layers: LayerAreas;
  /** Parts not counted because they are not closed, each with why. */
  leftOut: string[];
}

/** Cancel with cancelRepair(job), which makes this reject with CANCELLED. */
export async function fetchLayers(parts: PartMesh[], height: number, job: number, onProgress: (fraction: number) => void): Promise<LayerReply> {
  return (await runAnalysis("layers", { height }, parts, job, onProgress)).result as LayerReply;
}

/** The layer with the most area. */
export const largest = (l: LayerAreas): number => l.areas.reduce((best, a, i) => (a > l.areas[best] ? i : best), 0);

/** mm³ of all layers. */
export const layersVolume = (l: LayerAreas): number => l.areas.reduce((sum, a) => sum + a, 0) * l.height;

/** Round steps from 0 to at least `top`, about `count` of them. */
export function ticks(top: number, count: number): number[] {
  if (!(top > 0)) return [0, 1];
  const raw = top / count;
  const size = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * size).find((s) => s >= raw * 0.999) ?? 10 * size;
  return Array.from({ length: Math.ceil(top / step - 1e-9) + 1 }, (_, i) => Number((i * step).toPrecision(12)));
}

/**
 * The chart's line as [x, y] shares of the plot, x along the height. With more layers than `columns`, each column keeps
 * its smallest and its largest layer in their order, so a single wide layer never drops out.
 */
export function outline(areas: readonly number[], top: number, columns: number): [number, number][] {
  const n = areas.length;
  const at = (i: number): [number, number] => [(i + 0.5) / n, areas[i] / top];
  if (n <= 2 * columns) return areas.map((_, i) => at(i));
  const out: [number, number][] = [];
  for (let c = 0; c < columns; c++) {
    const from = Math.floor((c * n) / columns);
    const to = Math.floor(((c + 1) * n) / columns);
    let lo = from;
    let hi = from;
    for (let i = from; i < to; i++) {
      if (areas[i] < areas[lo]) lo = i;
      if (areas[i] > areas[hi]) hi = i;
    }
    for (const i of lo === hi ? [lo] : [Math.min(lo, hi), Math.max(lo, hi)]) out.push(at(i));
  }
  return out;
}

export function layerCells(l: LayerAreas): string[][] {
  return [[msg("Layer"), msg("From (mm)"), msg("To (mm)"), msg("Area (mm²)")], ...l.areas.map((a, i) => [String(i + 1), (l.from + i * l.height).toFixed(3), (l.from + (i + 1) * l.height).toFixed(3), a.toFixed(3)])];
}
