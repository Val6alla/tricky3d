// What a project file holds besides the fields other programs know, as JSON the window writes and checks: one text per
// part (metadata tricky3d:part) and one for the project (tricky3d:project), kept as they are by src-tauri/src/project.rs.
// The file may come from anywhere, so reading checks every field and leaves out what does not fit.
import type { LoosePiece } from "../repair/types";
import { PART_LODS, type NewPart, type Part, type Vec3 } from "../store";
import { settledPieces, type LooseEntry } from "../loose/carry";
import { fromBase64, toBase64 } from "../analysis/persist";
import { NO_PICTURE, type Paint, type PictureFile } from "../texture/paint";

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(isNum);
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The object a saved text holds; empty for a missing or damaged one. */
export function parsed(json: string | null | undefined): Record<string, unknown> {
  if (!json) return {};
  try {
    const raw: unknown = JSON.parse(json);
    return isObj(raw) ? raw : {};
  } catch {
    return {};
  }
}

/** The most pieces read back for one part. */
const MOST_PIECES = 10_000;

function pieceOf(raw: unknown): LooseEntry | null {
  if (!isObj(raw) || !isNum(raw.volume) || raw.volume <= 0 || !Array.isArray(raw.bounds)) return null;
  const [lo, hi] = raw.bounds as unknown[];
  if (raw.bounds.length !== 2 || !isVec3(lo) || !isVec3(hi) || lo.some((v, k) => v > hi[k])) return null;
  const frame = raw.frame;
  if (frame !== undefined && !(Array.isArray(frame) && frame.length === 16 && frame.every(isNum))) return null;
  // The triangle is looked for in the mesh, never taken from the file.
  return { volume: raw.volume, bounds: [lo, hi], triangle: 0, ...(frame ? { frame } : {}) };
}

const bytesOf = (a: Float32Array | Uint32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

/** The picture list of a project's saved text. */
export function readPictures(json: string | null | undefined): PictureFile[] {
  const raw = parsed(json).pictures;
  if (!Array.isArray(raw)) return [];
  // A damaged entry keeps its place, so the others keep their numbers.
  return raw.map((p): PictureFile => (isObj(p) && typeof p.name === "string" && typeof p.type === "string" && typeof p.data === "string" ? { name: p.name, type: p.type, data: p.data } : { name: "picture", type: "", data: "" }));
}

const savedPaint = new WeakMap<Paint, { uv: string; picture: string }>();

/** `pictures` is the project's list so far; the part's are added to it where they are new. */
function writePaint(paint: Paint, pictures: PictureFile[]) {
  let saved = savedPaint.get(paint);
  if (!saved) savedPaint.set(paint, (saved = { uv: toBase64(bytesOf(paint.uv)), picture: toBase64(bytesOf(paint.picture)) }));
  const places = paint.pictures.map((p) => {
    const at = pictures.indexOf(p);
    return at >= 0 ? at : pictures.push(p) - 1;
  });
  return { ...saved, pictures: places };
}

function readPaint(raw: unknown, pictures: readonly PictureFile[]): Paint | undefined {
  if (!isObj(raw) || typeof raw.uv !== "string" || typeof raw.picture !== "string" || !Array.isArray(raw.pictures)) return undefined;
  const own = raw.pictures.map((k) => (typeof k === "number" ? pictures[k] : undefined));
  const [uv, picture] = [fromBase64(raw.uv), fromBase64(raw.picture)];
  if (!own.every((p) => p !== undefined) || !uv || !picture || picture.length % 4 !== 0 || uv.length !== picture.length * 6) return undefined;
  const paint = { uv: new Float32Array(uv.slice().buffer), picture: new Uint32Array(picture.slice().buffer), pictures: own };
  return paint.picture.every((k) => k === NO_PICTURE || k < own.length) && paint.uv.every(Number.isFinite) ? paint : undefined;
}

/** The part fields in a saved text; `pictures` is the project's list. */
export function readPartExtras(json: string | undefined, pictures: readonly PictureFile[] = []): Partial<NewPart> {
  const raw = parsed(json);
  const loose = Array.isArray(raw.loose) ? raw.loose.slice(0, MOST_PIECES).flatMap((p) => pieceOf(p) ?? []) : [];
  const group = typeof raw.group === "string" ? raw.group.slice(0, 200).trim() : "";
  const paint = readPaint(raw.paint, pictures);
  const lod = PART_LODS.find((l) => l === raw.lod && l !== 100);
  return { ...(loose.length > 0 ? { loose } : {}), ...(lod ? { lod } : {}), ...(paint ? { paint } : {}), ...(raw.showColours === false ? { showColours: false } : {}), ...(group ? { group } : {}), ...(raw.zone === true ? { zone: true } : {}), ...(Number.isInteger(raw.plate) && (raw.plate as number) > 0 ? { plate: raw.plate as number } : {}) };
}

const MOST_PLATES = 1000;

/** The platforms in a project's saved text: their names, when there are several, and which is shown. */
export function readPlates(json: string | null | undefined): { plates?: string[]; plate?: number } {
  const { plates, plate } = parsed(json);
  if (!Array.isArray(plates) || plates.length < 2 || plates.length > MOST_PLATES) return {};
  return { plates: plates.map((n, i) => (typeof n === "string" && n.trim() ? n.slice(0, 200).trim() : `Platform ${i + 1}`)), plate: Number.isInteger(plate) && (plate as number) >= 0 && (plate as number) < plates.length ? (plate as number) : 0 };
}

/** The text a project keeps for a part, or undefined when there is nothing to keep. */
export function writePartExtras(p: Part, pictures: PictureFile[] = [], plate = 0): string | undefined {
  const loose: readonly LoosePiece[] = settledPieces(p) ?? p.loose ?? [];
  const out = { ...(loose.length > 0 ? { loose } : {}), ...(p.lod && p.lod !== 100 ? { lod: p.lod } : {}), ...(p.paint ? { paint: writePaint(p.paint, pictures) } : {}), ...(p.showColours === false ? { showColours: false } : {}), ...(p.group ? { group: p.group } : {}), ...(p.zone ? { zone: true } : {}), ...(plate > 0 ? { plate } : {}) };
  return Object.keys(out).length > 0 ? JSON.stringify(out) : undefined;
}
