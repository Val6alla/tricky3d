// Level of detail: the lighter copies parts are drawn with (Part.lod). Rust makes them one after another in the
// background (src-tauri/src/ops/lighten.rs), with Cancel in the status bar; until a copy is there, and wherever the
// part itself counts (clicks, measures, tools, exports), it is the full mesh. A copy belongs to its mesh object, and
// meshes are never changed, so an edit leaves the old copy behind.
import { isTauri } from "@tauri-apps/api/core";
import { invoke } from "../rust";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { decodeBundle, encodeBundle } from "../io/bundle";
import { nextJob } from "../jobs";
import { CANCELLED, cancelRepair } from "../repair/ipc";
import { useStore, type MeshData, type Part, type PartLod } from "../store";
import { flatColours, showsColours } from "../texture/paint";
import { startTask, toast } from "../ui";
import { msg, t } from "../texts";

export const LODS: readonly { lod: PartLod; label: string }[] = [
  { lod: "auto", label: msg("Automatic") },
  { lod: 100, label: "100%" },
  { lod: 50, label: "50%" },
  { lod: 25, label: "25%" },
  { lod: 10, label: "10%" },
];

/** What the tree row says about it; null at 100%. */
export const lodText = (lod: PartLod | undefined): string | null => (lod === undefined || lod === 100 ? null : lod === "auto" ? "(auto)" : `(${lod}%)`);

/** With fewer triangles a part is drawn in full at any level: that costs nothing, and a copy would only look worse. */
const LEAST = 1000;
/** Automatic leaves smaller parts alone: they turn smoothly as they are. */
const AUTO_FROM = 200_000;

/** The percentage of the copy the part is drawn with, or null when it needs none. */
function copyLevel(part: Pick<Part, "mesh" | "lod">): number | null {
  const n = part.mesh.indices.length / 3;
  const { lod } = part;
  if (lod === undefined || lod === 100 || n < LEAST) return null;
  if (lod === "auto") return n < AUTO_FROM ? null : 10;
  return lod;
}

interface Copy {
  mesh: MeshData;
  /** The part's triangle each triangle of the copy comes from. */
  origin: Uint32Array;
}

/** What to draw a part with. */
export interface LightCopy {
  mesh: MeshData;
  colors?: Uint8Array;
}

const copies = new WeakMap<MeshData, Map<number, Copy>>();
const plain = new WeakMap<Copy, LightCopy>();
const coloured = new WeakMap<Copy, WeakMap<Uint8Array, LightCopy>>();
/** Meshes Rust could not make a copy of: not tried again. */
const failed = new WeakSet<MeshData>();

/** Bumped when a copy is ready. */
export const useLod = create<{ version: number }>(() => ({ version: 0 }));

/** The copy to draw `part` with, the same object each time; null while there is none or it needs none. */
export function lightCopy(part: Pick<Part, "mesh" | "lod" | "color" | "colors" | "paint" | "showColours">): LightCopy | null {
  const level = copyLevel(part);
  const copy = level === null ? undefined : copies.get(part.mesh)?.get(level);
  if (!copy) return null;
  const own = showsColours(part) ? flatColours(part) : undefined;
  if (!own) {
    let light = plain.get(copy);
    if (!light) plain.set(copy, (light = { mesh: copy.mesh }));
    return light;
  }
  let byColors = coloured.get(copy);
  if (!byColors) coloured.set(copy, (byColors = new WeakMap()));
  let light = byColors.get(own);
  if (!light) {
    const colors = new Uint8Array(copy.origin.length * 3);
    copy.origin.forEach((t, i) => colors.set(own.subarray(3 * t, 3 * t + 3), 3 * i));
    byColors.set(own, (light = { mesh: copy.mesh, colors }));
  }
  return light;
}

async function makeCopy(mesh: MeshData, target: number, job: number, onProgress: (fraction: number) => void): Promise<Copy> {
  const unlisten = await listen<{ job: number; fraction: number }>("shape-progress", (e) => {
    if (e.payload.job === job) onProgress(e.payload.fraction);
  });
  try {
    const answer = decodeBundle(await invoke<ArrayBuffer>("lighten", encodeBundle({ job, target }, [{ info: {}, positions: mesh.positions, indices: mesh.indices }])));
    const [m] = answer.meshes;
    const origin = m?.extra?.origin;
    if (!(origin instanceof Uint32Array) || origin.length * 3 !== m.indices.length) throw new Error(t("The lighter copy came back damaged"));
    return { mesh: { positions: m.positions, indices: m.indices }, origin };
  } finally {
    unlisten();
  }
}

const waiting = (): Part | undefined =>
  useStore.getState().parts.find((p) => {
    const level = copyLevel(p);
    return level !== null && !failed.has(p.mesh) && !copies.get(p.mesh)?.has(level);
  });

let running: Promise<void> | null = null;

/** Makes the copies the parts still need, one at a time. */
async function makeCopies(): Promise<void> {
  for (let part = waiting(); part; part = waiting()) {
    const level = copyLevel(part)!;
    const { mesh } = part;
    const job = nextJob();
    let cancelled = false;
    const task = startTask(t("Making {part} lighter to draw", { part: part.name }), () => {
      cancelled = true;
      void cancelRepair(job);
    });
    try {
      const copy = await makeCopy(mesh, Math.floor((mesh.indices.length / 3) * (level / 100)), job, task.progress);
      if (!cancelled) {
        const known = copies.get(mesh) ?? new Map<number, Copy>();
        copies.set(mesh, known.set(level, copy));
        useLod.setState((l) => ({ version: l.version + 1 }));
      }
    } catch (err) {
      if (err === CANCELLED) cancelled = true;
      else {
        failed.add(mesh);
        toast(t("{part} is drawn in full: {reason}", { part: part.name, reason: err instanceof Error ? err.message : String(err) }), "warn");
      }
    } finally {
      task.end();
    }
    if (cancelled) {
      // Cancel is for all that wait: they are drawn in full, and their rows say so.
      const ids = useStore
        .getState()
        .parts.filter((p) => {
          const l = copyLevel(p);
          return l !== null && !copies.get(p.mesh)?.has(l);
        })
        .map((p) => p.id);
      useStore.getState().patchParts(ids, { lod: 100 }, msg("Level of detail"));
      toast(t("Cancelled. Parts without a lighter copy are drawn in full."));
    }
  }
}

/** Resolves when every part has the copy it needs. */
export function copiesReady(): Promise<void> {
  running ??= makeCopies().finally(() => {
    running = null;
  });
  return running;
}

/** Starts making copies whenever the parts need new ones. Returns the function that stops it. */
export function startCopies(): () => void {
  const look = () => {
    if (isTauri() && !running && waiting()) void copiesReady();
  };
  look();
  return useStore.subscribe((s, prev) => {
    if (s.parts !== prev.parts) look();
  });
}

/** View › Level of detail: every selected part. */
export function setLevelOfDetail(lod: PartLod): void {
  const { selection, patchParts } = useStore.getState();
  if (selection.length === 0) toast(t("Select the parts to draw lighter first."));
  else patchParts(selection, { lod }, msg("Level of detail"));
}
