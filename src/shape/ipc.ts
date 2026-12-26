// Typed wrapper for the shape_run command (src-tauri/src/jobs/solids.rs). Rust does all the geometry.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { encodeBundle } from "../io/bundle";
import { analyzed, opResult, partMeshes, type AnalyzedMesh, type PartMesh } from "../io/ipc";
import type { ShapeProgress, ShapeTool } from "./types";

export const SHAPE_PROGRESS = "shape-progress";

/** What the tool made of one part: its pieces in Rust's order (none: the part stays as it is), and what to say. */
export interface ShapeResult {
  pieces: { side: string; result: AnalyzedMesh }[];
  notes: string[];
}

/** Runs `tool` on each part. Cancel with cancelRepair(job), which makes this reject with CANCELLED. */
export async function runShape(parts: PartMesh[], tool: ShapeTool, job: number, onProgress?: (fraction: number) => void): Promise<ShapeResult[]> {
  const unlisten = onProgress
    ? await listen<ShapeProgress>(SHAPE_PROGRESS, (event) => {
        if (event.payload.job === job) onProgress(event.payload.fraction);
      })
    : null;
  try {
    const { meta, meshes } = opResult(await invoke<ArrayBuffer>("shape_run", encodeBundle({ job, tool }, partMeshes(parts))));
    const notes = (meta.notes ?? []) as { source: number; text: string }[];
    return parts.map((_, i) => ({
      pieces: meshes.filter((m) => m.info.source === i).map((m) => ({ side: String(m.info.side), result: analyzed(m) })),
      notes: notes.filter((n) => n.source === i).map((n) => n.text),
    }));
  } finally {
    unlisten?.();
  }
}
