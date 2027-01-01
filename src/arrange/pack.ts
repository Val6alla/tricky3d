// Pack: the methods, their fields as the dialog holds them, checked into the settings Rust takes
// (src-tauri/src/arrange/pack.rs Method), the presets kept in the app's settings folder, and the run itself: the parts
// packed, Rust's answer applied as one undo step, and those that do not fit named.
import { presetsWith, presetsWithout, type PresetMap, type PresetValues } from "../dialogs/presets";
import { loadSetting, saveSetting, useStore, type Part } from "../store";
import { parseField, transformTargets } from "../transformTools";
import { toast, useUi } from "../ui";
import { arrangeJob, inTheWay, refusedNow } from "./session";
import { msg, namesOf, t, tn } from "../texts";

export type PackMethod = "bounding-box" | "scanline2d" | "scanline3d" | "monte-carlo" | "true-shape-2d";

/** The Pack menu's entries in the reference's order; those marked are Soon. */
export const PACK_METHODS: { value: PackMethod | "gravity" | "true-shape-3d"; label: string; soon?: boolean }[] = [
  { value: "bounding-box", label: msg("3D packing: Bounding box") },
  { value: "scanline2d", label: msg("2D packing: Scanline") },
  { value: "scanline3d", label: msg("3D packing: Scanline") },
  { value: "monte-carlo", label: msg("3D packing: Monte Carlo") },
  { value: "gravity", label: msg("3D packing: Gravity"), soon: true },
  { value: "true-shape-2d", label: msg("2D packing: True Shape") },
  { value: "true-shape-3d", label: msg("3D packing: True Shape"), soon: true },
];

export const methodLabel = (m: PackMethod) => PACK_METHODS.find((p) => p.value === m)?.label ?? m;

/** Z-rotation steps: turns tried per full turn (1 is none), as the reference lists them by angle. */
export const Z_STEPS: { value: number; label: string }[] = [
  { value: 1, label: msg("None") },
  { value: 2, label: "180°" },
  { value: 4, label: "90°" },
  { value: 6, label: "60°" },
  { value: 8, label: "45°" },
  { value: 12, label: "30°" },
  { value: 18, label: "20°" },
];

/** The smaller steps 2D True Shape has besides. */
export const FINE_Z_STEPS = [...Z_STEPS, { value: 24, label: "15°" }, { value: 36, label: "10°" }];

/** How long 2D True Shape looks for a better packing, in seconds. */
export const TIME_LIMITS: { value: number; label: string }[] = [
  { value: 10, label: msg("10 seconds") },
  { value: 30, label: msg("30 seconds") },
  { value: 120, label: msg("2 minutes") },
];

/** Every field of every method, as typed. One object, so switching methods keeps what was typed. */
export interface PackFields {
  method: PackMethod;
  /** 1 (accurate) to 9 (fast). */
  performance: number;
  distance: string;
  voxel: string;
  wall: string;
  floor: string;
  ceiling: string;
  stack: boolean;
  align: boolean;
  zSteps: number;
  /** 2D: cells added round each outline, 0 (none), 1 (small) or 2 (large). */
  spacing: number;
  flip: boolean;
  limitHeight: boolean;
  height: string;
  rotation: "free" | "z" | "none";
  seed: string;
  /** 2D True Shape: one of TIME_LIMITS. */
  seconds: number;
  onlySelected: boolean;
}

/** The reference's defaults, method by method: they share a field where they agree. */
export const DEFAULT_PACK: Record<PackMethod, PackFields> = (() => {
  const base: PackFields = {
    method: "bounding-box",
    performance: 5,
    distance: "1",
    voxel: "5",
    wall: "0",
    floor: "0",
    ceiling: "0",
    stack: true,
    align: true,
    zSteps: 12,
    spacing: 1,
    flip: true,
    limitHeight: false,
    height: "100",
    rotation: "z",
    seed: "1",
    seconds: 30,
    onlySelected: false,
  };
  return {
    "bounding-box": base,
    scanline2d: { ...base, method: "scanline2d", voxel: "1", wall: "4" },
    scanline3d: { ...base, method: "scanline3d", voxel: "2" },
    "monte-carlo": { ...base, method: "monte-carlo" },
    // 2 mm is what Scanline's Small leaves on its 1 mm cells.
    "true-shape-2d": { ...base, method: "true-shape-2d", distance: "2", wall: "4", zSteps: 24 },
  };
})();

export const PACK_KEY = "tricky3d.pack";

/** What is remembered: the method used last, and each method's own fields (their ranges differ). */
interface SavedPack {
  method?: PackMethod;
  fields?: Partial<Record<PackMethod, Partial<PackFields>>>;
}

function loadSaved(): SavedPack {
  try {
    const saved = JSON.parse(loadSetting(PACK_KEY) ?? "{}") as SavedPack | null;
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

const isMethod = (m: unknown): m is PackMethod => typeof m === "string" && m in DEFAULT_PACK;

/** `method`'s fields as used last, else its defaults; without `method`, the method used last. */
export function loadPack(method?: PackMethod): PackFields {
  const saved = loadSaved();
  const m = method ?? (isMethod(saved.method) ? saved.method : "bounding-box");
  const own = saved.fields?.[m];
  return { ...DEFAULT_PACK[m], ...(own && typeof own === "object" ? pickFields(own) : {}), method: m };
}

/** Only the known fields of the right types, so a damaged or older entry cannot break the dialog. */
export function pickFields(raw: Partial<PackFields>): Partial<PackFields> {
  const out: Partial<PackFields> = {};
  const d = DEFAULT_PACK["bounding-box"];
  for (const key of Object.keys(d) as (keyof PackFields)[]) {
    if (key === "method") continue;
    if (raw[key] !== undefined && typeof raw[key] === typeof d[key]) (out as Record<string, unknown>)[key] = raw[key];
  }
  return out;
}

/** Remembers `fields` as their method's, and that method as the one used last. */
export function savePack(fields: PackFields): void {
  const saved = loadSaved();
  saveSetting(PACK_KEY, JSON.stringify({ method: fields.method, fields: { ...(saved.fields ?? {}), [fields.method]: fields } }));
}

const mm = (text: string): number | null => {
  const v = parseField(text);
  return Number.isFinite(v) && v >= 0 && v <= 100000 ? v : null;
};

export type PackCheck = { settings: Record<string, unknown>; problem: null } | { settings: null; problem: string };

/** The `pack` settings for Rust, or what to fix. `platformHeight` turns a height limit into a ceiling distance. */
export function checkPack(f: PackFields, platformHeight: number): PackCheck {
  const fail = (problem: string): PackCheck => ({ settings: null, problem });
  const wall = mm(f.wall);
  if (wall === null) return fail(t("Enter a distance to the side walls of 0 mm or more."));
  const floor = mm(f.floor);
  if (floor === null) return fail(t("Enter a distance to the platform of 0 mm or more."));
  let ceiling = 0;
  if (f.method === "bounding-box") {
    const c = mm(f.ceiling);
    if (c === null) return fail(t("Enter a distance to the ceiling of 0 mm or more."));
    ceiling = c;
  } else if (f.limitHeight) {
    const h = mm(f.height);
    if (h === null || h <= 0 || h > platformHeight) return fail(t("Enter a height limit above 0 and up to {max} mm.", { max: platformHeight }));
    ceiling = platformHeight - h;
  }
  const voxel = mm(f.voxel);
  switch (f.method) {
    case "bounding-box": {
      const distance = mm(f.distance);
      if (distance === null) return fail(t("Enter a minimum part distance of 0 mm or more."));
      if (voxel === null || voxel < 0.001) return fail(t("Enter a voxel size of at least 0.001 mm."));
      return { settings: { method: f.method, distance, voxel, wall, floor, ceiling, stack: f.stack }, problem: null };
    }
    case "scanline2d":
      if (voxel === null || voxel < 0.5 || voxel > 2.5) return fail(t("Pick a voxel size from 0.5 to 2.5 mm."));
      return {
        settings: { method: f.method, performance: f.performance, align: f.align, zSteps: f.zSteps, wall, spacing: f.spacing, voxel },
        problem: null,
      };
    case "true-shape-2d": {
      const distance = mm(f.distance);
      if (distance === null || distance > 100) return fail(t("Enter a minimum part distance from 0 to 100 mm."));
      const seconds = TIME_LIMITS.some((t) => t.value === f.seconds) ? f.seconds : 30;
      return { settings: { method: f.method, align: f.align, zSteps: f.zSteps, wall, distance, seconds, seed: 1 }, problem: null };
    }
    case "scanline3d":
      if (voxel === null || voxel < 1 || voxel > 5) return fail(t("Pick a voxel size from 1 to 5 mm."));
      return {
        settings: { method: f.method, performance: f.performance, voxel, zSteps: f.zSteps, flip: f.flip, wall, floor, ceiling },
        problem: null,
      };
    case "monte-carlo": {
      const distance = mm(f.distance);
      if (distance === null) return fail(t("Enter a minimum distance between parts of 0 mm or more."));
      const seed = parseField(f.seed);
      if (!Number.isInteger(seed) || seed < 0 || seed > Number.MAX_SAFE_INTEGER) return fail(t("Enter a whole number of 0 or more for the seed."));
      return {
        settings: { method: f.method, performance: f.performance, distance, rotation: f.rotation, wall, floor, ceiling, seed },
        problem: null,
      };
    }
  }
}

/** The parts a pack moves (shown, unlocked; only the selected ones if asked) and the ones that stay. */
export function packTargets(parts: Part[], selection: string[], onlySelected: boolean): { targets: Part[]; others: Part[] } {
  const chosen = onlySelected ? transformTargets({ parts, selection }).parts.filter((p) => !p.zone) : parts.filter((p) => p.visible && !p.locked && !p.zone);
  const ids = new Set(chosen.map((p) => p.id));
  return { targets: chosen, others: parts.filter((p) => !ids.has(p.id)) };
}

/** Home › Pack ▸ a method, Arrange › Packing: opens the dialog, or says why not. */
export function openPack(method?: PackMethod): void {
  if (refusedNow(t("Packing"))) return;
  const s = useStore.getState();
  if (!s.parts.some((p) => p.visible && !p.locked && !p.zone)) {
    toast(s.parts.length ? t("Every part is locked or hidden: there is nothing to pack.") : t("There are no parts to pack."));
    return;
  }
  useUi.getState().openDialog({ kind: "pack", method: method ?? loadPack().method });
}

const percent = (v: number) => `${(v * 100).toFixed(1)} %`;

/**
 * Packs with the dialog's fields: one undo step "Pack" when anything moved. Parts that do not fit go beside the platform
 * and are named. Returns the answer's numbers, or null when it was cancelled, refused or failed (said in a toast).
 */
export async function runPack(fields: PackFields): Promise<{ packed: number; aside: string[]; height: number; density: number } | null> {
  const s = useStore.getState();
  const check = checkPack(fields, s.platform[2]);
  if (!check.settings) {
    toast(check.problem, "warn");
    return null;
  }
  if (refusedNow(t("Packing"))) return null;
  const { targets, others } = packTargets(inTheWay(s), s.selection, fields.onlySelected);
  if (targets.length === 0) {
    toast(fields.onlySelected ? t("Select the shown, unlocked parts to pack first.") : t("There are no shown, unlocked parts to pack."));
    return null;
  }
  savePack(fields);
  const answer = await arrangeJob(t("Pack"), "pack", { pack: check.settings }, targets, others);
  if (!answer) return null;
  const list = (answer.matrices ?? []) as number[][];
  const fits = (answer.fits ?? []) as boolean[];
  const matrices = new Map<string, number[]>();
  targets.forEach((p, i) => {
    if (list[i]?.length === 16) matrices.set(p.id, list[i]);
  });
  useStore.getState().setPartMatrices(matrices, msg("Pack"));
  const aside = targets.filter((_, i) => fits[i] === false).map((p) => p.name);
  const height = Number(answer.height ?? 0);
  const density = Number(answer.density ?? 0);
  const packed = targets.length - aside.length;
  const summary = tn("Packed {n} part: {height} mm high, {share} of the room up to there.", "Packed {n} parts: {height} mm high, {share} of the room up to there.", packed, { height: height.toFixed(1), share: percent(density) });
  if (aside.length) {
    const names = namesOf(aside, 6);
    toast(`${summary} ${tn("{n} part does not fit and is beside the platform: {names}.", "{n} parts do not fit and are beside the platform: {names}.", aside.length, { names })}`, "warn");
  } else {
    toast(summary);
  }
  return { packed, aside, height, density };
}

// ---------------------------------------------------------------------------------------------
// Presets: by method, then by name, in the app's settings folder (src-tauri/src/jobs/arrange.rs PRESETS_FILE).

// The row itself is src/dialogs/PresetRow.tsx, shared with the analyses and the mesh tools.

export type Presets = PresetMap;

/** What a packing preset keeps: the fields without the method, which is its scope. */
export function presetValues(fields: PackFields): PresetValues {
  const { method: _method, ...rest } = fields;
  return rest;
}

/** `presets` with the fields saved as `name` for the fields' method (replacing one of that name). */
export function withPreset(presets: Presets, name: string, fields: PackFields): Presets {
  return presetsWith(presets, fields.method, name, presetValues(fields));
}

/** `presets` without `name` for `method`. */
export function withoutPreset(presets: Presets, method: PackMethod, name: string): Presets {
  return presetsWithout(presets, method, name);
}
