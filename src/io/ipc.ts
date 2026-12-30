// Typed wrappers for the Rust commands in src-tauri/src/commands.rs. Meshes travel as bundles
// (src/io/bundle.ts), never as JSON arrays.
import type { Paint, PictureFile } from "../texture/paint";
import { Channel } from "@tauri-apps/api/core";
import { invoke } from "../rust";
import { listen } from "@tauri-apps/api/event";
import type { CutPlane } from "../ops/types";
import type { MeshData, PartRotation, Vec3 } from "../store";
import { decodeBundle, encodeBundle, type InMesh, type OutMesh } from "./bundle";
import { t } from "../texts";

/** A format tricky3D reads, by its main extension ("wrl" is VRML, also X3D's classic text). */
export type ImportFormat = "stl" | "obj" | "ply" | "3mf" | "amf" | "off" | "wrl" | "x3d" | "3ds" | "gts";
export type ExportFormat = "stl-binary" | "stl-ascii" | "obj" | "ply" | "3mf" | "amf" | "off" | "wrl" | "x3d" | "3ds" | "gts";
/** A type in the Export dialog's list: the extension of a format tricky3D writes. */
export type ExportType = "stl" | "3mf" | "obj" | "ply" | "amf" | "off" | "wrl" | "x3d" | "3ds" | "gts";

/** Mesh measurements in part-local millimetres, computed in Rust. */
export interface MeshStats {
  triangles: number;
  vertices: number;
  /** mm³, signed-tetrahedron sum (positive for an outward-facing closed mesh). */
  volume: number;
  /** mm². */
  area: number;
  /** Triangles joined across edges with exactly two triangles facing the same way, as the reference tool counts shells. */
  shells: number;
  /** Edges used by exactly one triangle. */
  openEdges: number;
  /** Edges used by three or more triangles. */
  nonManifoldEdges: number;
}

export interface ImportProgress {
  stage: "read" | "parse" | "weld" | "analyze";
  /** 0..1 over the whole import. */
  fraction: number;
}

/** A mesh read from a file, with its part fields. */
export interface LoadedMesh {
  name: string;
  /** Column-major local-to-world matrix; identity when the file has none. */
  matrix: number[] | null;
  mesh: MeshData;
  stats: MeshStats | null;
  /** Problem-edge segments for the viewport, computed in Rust. */
  edges: Float32Array | null;
  // Project files only.
  color?: string;
  visible?: boolean;
  transparent?: boolean;
  locked?: boolean;
  /** Its own packing priority and rotation, when the project file holds them. */
  priority?: number;
  rotation?: PartRotation;
  /** Measure mode's measurements, as the project file holds them (JSON); checked by src/measure/persist.ts. */
  measurements?: string;
  /** The part's analyses, as the project file holds them (JSON); checked by src/analysis/persist.ts. */
  analyses?: string;
  /** A colour per triangle (r, g, b bytes) in base64, as the project file holds it. */
  colors?: string;
  /** The file the part was imported from, as the project file holds it. */
  source?: string;
  /** tricky3D's other fields of the part, as the project file holds them (JSON); checked by src/io/extras.ts. */
  extras?: string;
  /** Imports only: a colour per triangle (r, g, b bytes) where the file gives several. */
  triangleColors?: Uint8Array;
  /** Pictures over the triangles, where the file has any. */
  paint?: Paint;
}

export interface ImportResult {
  format: ImportFormat;
  /** Objects in the file before any merging. */
  objectCount: number;
  /** True when the file has several objects that `merge` would join. */
  splittable: boolean;
  warnings: string[];
  meshes: LoadedMesh[];
  /** Millimetres per unit the file was read in: the unit asked for, else the one the file names; null when it names none (read as millimetres). */
  unit?: number | null;
  pictures?: PictureFile[];
}

export interface ProjectResult {
  /** From the tricky3d:platform metadata; null for a 3MF written by another program. */
  platform: Vec3 | null;
  warnings: string[];
  meshes: LoadedMesh[];
  /** What tricky3D keeps for the whole project (JSON); checked by src/io/extras.ts. */
  extras?: string;
  /** The pictures of a 3MF another program wrote. */
  pictures?: PictureFile[];
}

/**
 * A part going to a file. The matrix is baked into the vertices, so every program sees the part where it sits on the
 * platform; a project also keeps the matrix itself, to take it back out when the project opens.
 */
export interface MeshOut {
  name: string;
  matrix: number[];
  mesh: MeshData;
  color?: string;
  visible?: boolean;
  transparent?: boolean;
  locked?: boolean;
  /** Its own packing priority and rotation (projects only). */
  priority?: number;
  rotation?: PartRotation;
  /** JSON of the part's measurements (projects only). */
  measurements?: string;
  /** JSON of the part's analyses (projects only). */
  analyses?: string;
  /** Base64 of the part's triangle colours (projects only). */
  colors?: string;
  /** The file the part was imported from (projects only). */
  source?: string;
  /** JSON of the part's other fields (projects only). */
  extras?: string;
  /** Exports only: 0xRRGGBB per triangle, and with it the pictures over them (indices into the export's list). */
  look?: { colors: Uint32Array; uv?: Float32Array; picture?: Uint32Array };
}

interface MeshInfo {
  name: string;
  matrix?: number[];
  stats?: MeshStats;
  color?: string;
  visible?: boolean;
  transparent?: boolean;
  locked?: boolean;
  priority?: number;
  rotation?: PartRotation;
  measurements?: string;
  analyses?: string;
  colors?: string;
  source?: string;
  extras?: string;
}

function loadedMeshes(buffer: ArrayBuffer) {
  return decodeBundle<Record<string, unknown>, MeshInfo>(buffer);
}

/** Triangle colours packed one 0xRRGGBB per triangle (Rust's import) as r, g, b bytes. */
export function unpackColors(packed: Uint32Array): Uint8Array {
  const out = new Uint8Array(packed.length * 3);
  packed.forEach((c, i) => {
    out[3 * i] = (c >> 16) & 255;
    out[3 * i + 1] = (c >> 8) & 255;
    out[3 * i + 2] = c & 255;
  });
  return out;
}

function toLoaded(m: {
  info: MeshInfo;
  positions: Float32Array;
  indices: Uint32Array;
  edges: Float32Array | null;
  extra?: Record<string, Float32Array | Uint32Array>;
}, pictures: PictureFile[]): LoadedMesh {
  const { name, matrix, stats, ...rest } = m.info;
  const packed = m.extra?.colors;
  const { uv, picture } = m.extra ?? {};
  const paint = uv instanceof Float32Array && picture instanceof Uint32Array && picture.length * 3 === m.indices.length ? { uv, picture, pictures } : undefined;
  return {
    ...rest,
    name,
    matrix: matrix ?? null,
    stats: stats ?? null,
    edges: m.edges,
    mesh: { positions: m.positions, indices: m.indices },
    ...(packed instanceof Uint32Array && packed.length * 3 === m.indices.length ? { triangleColors: unpackColors(packed) } : {}),
    ...(paint ? { paint } : {}),
  };
}

function progressChannel(onProgress?: (p: ImportProgress) => void): Channel<ImportProgress> {
  const channel = new Channel<ImportProgress>();
  if (onProgress) channel.onmessage = onProgress;
  return channel;
}

/**
 * Reads a mesh file on a background thread and welds it. With `merge` a file with several objects
 * becomes one mesh; otherwise each object is its own mesh. `units` is millimetres per unit to read it
 * in, or null for the file's own (Import options). Rejects with a message to show the user.
 */
export async function importMesh(
  path: string,
  merge: boolean,
  onProgress?: (p: ImportProgress) => void,
  units: number | null = null,
): Promise<ImportResult> {
  const buffer = await invoke<ArrayBuffer>("import_mesh", { path, merge, units, onProgress: progressChannel(onProgress) });
  const { meta, meshes } = loadedMeshes(buffer);
  const pictures = picturesOf(meta);
  return {
    format: meta.format as ImportFormat,
    objectCount: meta.objectCount as number,
    splittable: meta.splittable as boolean,
    warnings: (meta.warnings as string[] | undefined) ?? [],
    meshes: meshes.map((m) => toLoaded(m, pictures)),
    pictures,
    unit: typeof meta.unit === "number" ? meta.unit : null,
  };
}

/** Reads a project (.3mf): parts with names, transforms and display fields, plus the platform size. */
export async function openProjectFile(path: string, onProgress?: (p: ImportProgress) => void): Promise<ProjectResult> {
  const buffer = await invoke<ArrayBuffer>("open_project", { path, onProgress: progressChannel(onProgress) });
  const { meta, meshes } = loadedMeshes(buffer);
  return {
    platform: (meta.platform as Vec3 | null | undefined) ?? null,
    warnings: (meta.warnings as string[] | undefined) ?? [],
    meshes: meshes.map((m) => toLoaded(m, picturesOf(meta))),
    pictures: picturesOf(meta),
    extras: typeof meta.extras === "string" ? meta.extras : undefined,
  };
}

const picturesOf = (meta: Record<string, unknown>) => (meta.pictures as PictureFile[] | undefined) ?? [];

function outMeshes(meshes: MeshOut[]): OutMesh[] {
  return meshes.map(({ mesh, look, ...info }) => ({ info, positions: mesh.positions, indices: mesh.indices, ...(look ? { extra: look as Record<string, Uint32Array | Float32Array> } : {}) }));
}

/**
 * Writes the meshes into one file of `format`, each with its matrix baked into the vertices. Unless `replace`, it writes
 * nothing while any of the files an OBJ's colours go to beside it is already there, and answers their names instead.
 */
export async function exportMeshes(path: string, format: ExportFormat, replace: boolean, meshes: MeshOut[], pictures: readonly PictureFile[] = []): Promise<string[]> {
  return invoke<string[]>("export_mesh", encodeBundle({ path, format, replace, pictures }, outMeshes(meshes)));
}

/** What exportEach did: the files it wrote, or, when it wrote none, the files that are already there. */
export interface EachResult {
  written: string[];
  existing: string[];
  /** Cancelled before the last file: `written` names those that were done. */
  stopped?: boolean;
}

/**
 * Writes one file of `format` per part into the folder of `path` (picked with pickExportFile for one file per part),
 * each named after its part with its matrix baked in. Unless `replace`, it writes nothing while any of those files is
 * already there and names them instead. `run`: its job number, which cancelRepair stops between two files, and progress.
 */
export async function exportEach(
  path: string,
  format: ExportFormat,
  replace: boolean,
  meshes: MeshOut[],
  shells: boolean,
  pictures: readonly PictureFile[],
  run: JobRun,
): Promise<EachResult> {
  return withShapeProgress(run, () => invoke<EachResult>("export_each", encodeBundle({ job: run.job, path, format, replace, shells, pictures }, outMeshes(meshes))));
}

/** A job in Rust: its number, which cancelRepair stops, and who hears its progress (0..1). */
export interface JobRun {
  job: number;
  onProgress(fraction: number): void;
}

async function withShapeProgress<T>(run: JobRun, work: () => Promise<T>): Promise<T> {
  const unlisten = await listen<{ job: number; fraction: number }>("shape-progress", ({ payload }) => {
    if (payload.job === run.job) run.onProgress(payload.fraction);
  });
  try {
    return await work();
  } finally {
    unlisten();
  }
}

/** Writes the project as the next autosave, into tricky3D's own folder (src-tauri/src/autosave.rs). */
export async function autosaveProject(platform: Vec3, meshes: MeshOut[], extras?: string): Promise<void> {
  await invoke("autosave_write", encodeBundle({ platform, extras }, outMeshes(meshes)));
}

/** The autosave a crashed run left: its id and when it was written (ms since 1970). */
export interface Recovery {
  id: string;
  savedAt: number;
}

export function autosaveRecovery(): Promise<Recovery | null> {
  return invoke<Recovery | null>("autosave_recovery");
}

/** Reads autosave `id` as a project. */
export async function openAutosave(id: string, onProgress?: (p: ImportProgress) => void): Promise<ProjectResult> {
  const buffer = await invoke<ArrayBuffer>("autosave_restore", { id, onProgress: progressChannel(onProgress) });
  const { meta, meshes } = loadedMeshes(buffer);
  return {
    platform: (meta.platform as Vec3 | null | undefined) ?? null,
    warnings: (meta.warnings as string[] | undefined) ?? [],
    meshes: meshes.map((m) => toLoaded(m, picturesOf(meta))),
    pictures: picturesOf(meta),
    extras: typeof meta.extras === "string" ? meta.extras : undefined,
  };
}

/** The crashed run was dealt with: it is not offered again. */
export function dismissAutosave(): Promise<void> {
  return invoke("autosave_dismiss");
}

/** File › Recent files: a file opened, imported or saved, as Rust keeps them (src-tauri/src/recent.rs). */
export interface RecentFile {
  path: string;
  kind: "project" | "mesh";
}

/** The recent files, newest first; Rust drops the ones that are gone. */
export function recentFiles(): Promise<RecentFile[]> {
  return invoke<RecentFile[]>("recent_list");
}

/** Lets the window read a recent file again; rejects with a sentence when it is gone. */
export function grantRecent(path: string): Promise<RecentFile["kind"]> {
  return invoke<RecentFile["kind"]>("recent_open", { path });
}

/** Writes a project 3MF: one object and one build item per part, each where it sits on the platform, plus the platform. */
export async function saveProjectFile(path: string, platform: Vec3, meshes: MeshOut[], extras?: string): Promise<void> {
  await invoke("save_project", encodeBundle({ path, platform, extras }, outMeshes(meshes)));
}

/** Measures meshes in Rust, in the given order. */
export async function fetchStats(meshes: MeshData[]): Promise<MeshStats[]> {
  const out = meshes.map((mesh, i) => ({ info: { name: String(i) }, positions: mesh.positions, indices: mesh.indices }));
  return invoke<MeshStats[]>("mesh_stats", encodeBundle({}, out));
}

// ---------------------------------------------------------------------------------------------
// Mesh operations (src-tauri/src/jobs.rs). Rust bakes each part's matrix into its vertices first and
// returns world-space meshes, measured like an import so the info panel and viewport need no pass.

/** A part going to a mesh operation: its part-local mesh and its matrix. */
export interface PartMesh {
  name: string;
  mesh: MeshData;
  matrix: readonly number[];
}

/** A world-space mesh an operation made, with its stats and problem edges (prime meshCache with both). */
export interface AnalyzedMesh {
  mesh: MeshData;
  stats: MeshStats;
  edges: Float32Array;
}

/** One side of a cut part: "below" is the side the plane normal points away from ("cut 1"). */
export interface CutPiece extends AnalyzedMesh {
  side: "below" | "above";
}

export interface OpInfo {
  source?: number;
  side?: "below" | "above";
  stats?: MeshStats;
}

export function partMeshes(parts: PartMesh[]): OutMesh[] {
  return parts.map(({ name, mesh, matrix }) => ({ info: { name, matrix: [...matrix] }, positions: mesh.positions, indices: mesh.indices }));
}

export function opResult(buffer: ArrayBuffer) {
  return decodeBundle<Record<string, unknown>, OpInfo>(buffer);
}

export function analyzed(m: InMesh<OpInfo>): AnalyzedMesh {
  if (!m.info.stats || !m.edges) throw new Error(t("The measurements of a result mesh are missing"));
  return { mesh: { positions: m.positions, indices: m.indices }, stats: m.info.stats, edges: m.edges };
}

/**
 * Each part's connected shells, largest volume first. `count` 1 means the part has one shell; `shells` is then empty.
 * With `keepCavities` a cavity stays with the shell round it.
 */
export async function splitShells(parts: PartMesh[], keepCavities = false): Promise<{ count: number; shells: AnalyzedMesh[] }[]> {
  const { meta, meshes } = opResult(await invoke<ArrayBuffer>("split_shells", encodeBundle({ keepCavities }, partMeshes(parts))));
  const counts = meta.counts as number[];
  return parts.map((_, i) => ({ count: counts[i], shells: meshes.filter((m) => m.info.source === i).map(analyzed) }));
}

/** One mesh holding every part's triangles as they are (no welding), in the given order. */
export async function mergeMeshes(parts: PartMesh[]): Promise<AnalyzedMesh> {
  const { meshes } = opResult(await invoke<ArrayBuffer>("merge_meshes", encodeBundle({}, partMeshes(parts))));
  return analyzed(meshes[0]);
}

/**
 * Cuts each part with the Rust triangle clipper. With `cap` the closed loops of the outline are filled;
 * `openOutline` tells that some loop was open and stays unfilled; `sound`, that the capped pieces are closed solids that
 * together are the part. `gap` moves the "above" piece along the normal. `run`: its job number, which cancelRepair
 * stops (this rejects with CANCELLED then), and progress.
 */
export async function cutMeshes(
  parts: PartMesh[],
  plane: CutPlane,
  cap: boolean,
  gap: number,
  run: JobRun,
): Promise<{ pieces: CutPiece[]; openOutline: boolean; sound: boolean }[]> {
  const meta = { job: run.job, normal: plane.normal, offset: plane.offset, cap, gap };
  const result = opResult(await withShapeProgress(run, () => invoke<ArrayBuffer>("cut_meshes", encodeBundle(meta, partMeshes(parts)))));
  const open = result.meta.openOutline as boolean[];
  const sound = result.meta.sound as boolean[];
  return parts.map((_, i) => ({
    pieces: result.meshes.filter((m) => m.info.source === i).map((m) => ({ ...analyzed(m), side: m.info.side ?? "below" })),
    openOutline: open[i],
    sound: sound[i],
  }));
}

/** Stats and problem edges of world-space meshes made elsewhere (the manifold worker), in order. */
export async function analyzeMeshes(meshes: MeshData[]): Promise<{ stats: MeshStats; edges: Float32Array }[]> {
  const out = meshes.map((mesh, i) => ({ info: { name: String(i) }, positions: mesh.positions, indices: mesh.indices }));
  const result = opResult(await invoke<ArrayBuffer>("analyze_meshes", encodeBundle({}, out)));
  return result.meshes.map((m) => {
    const { stats, edges } = analyzed(m);
    return { stats, edges };
  });
}

// ---------------------------------------------------------------------------------------------
// File dialogs. Rust runs them so it knows which paths the user picked: the file commands above
// refuse every path that was not picked in one of these or dropped on the window.

export interface FileFilter {
  name: string;
  extensions: string[];
}

/**
 * The open dialog. Rust sets its format menu: all supported files (selected), then each format, then
 * all files. The files picked, or none when cancelled.
 */
export function pickFiles(options: { title: string; multiple: boolean }): Promise<string[]> {
  return invoke<string[]>("pick_files", options);
}

/**
 * The File › Open dialog (Rust sets its title, and the formats as for pickFiles); the file picked, or
 * null when cancelled. Only a 3MF picked here may be saved back to after it opens as a project; an
 * imported or dropped 3MF stays read-only.
 */
export function pickOpenFile(): Promise<string | null> {
  return invoke<string | null>("pick_open_file");
}

/**
 * The save dialog, with `defaultPath`'s name filled in. It opens in `defaultPath`'s folder, or when Rust does not know
 * that folder (no file picked there) or it no longer exists, in `fallbackFolder`; the path picked, or null when
 * cancelled.
 */
export function pickSaveFile(options: { title: string; defaultPath?: string; fallbackFolder?: string; filters: FileFilter[] }): Promise<string | null> {
  return invoke<string | null>("pick_save_file", options);
}

/** The file picked in the Export dialog and the type that was selected. */
export interface ExportPick {
  path: string;
  format: ExportType;
}

/**
 * The Export dialog: every format tricky3D writes, with `format` selected; the file name's extension decides in the end. It
 * opens as pickSaveFile does. With `each` the parts go one file each into the folder picked, and the system does not ask about replacing
 * the name picked; otherwise it does. Null when cancelled.
 */
export function pickExportFile(options: {
  title: string;
  defaultPath?: string;
  fallbackFolder?: string;
  format: ExportType;
  each: boolean;
}): Promise<ExportPick | null> {
  return invoke<ExportPick | null>("pick_export_file", options);
}
