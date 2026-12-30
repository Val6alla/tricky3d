// Colours and pictures a part has from its file: a colour per triangle (Part.colors) and pictures laid over its
// triangles (Part.paint). View › Show texture and colour turns both on and off per part (Part.showColours). Pictures
// stay the bytes of their file; decodePictures() makes them drawable, once, before their parts are added.
import type { Part } from "../store";
import { msg, tn } from "../texts";

/** A picture as its file has it. Parts from one file share the object, and a project saves it once. */
export interface PictureFile {
  name: string;
  /** Media type, e.g. "image/png". */
  type: string;
  /** Its bytes in base64. */
  data: string;
}

/** Paint.picture of a triangle without a picture. */
export const NO_PICTURE = 0xffffffff;

export interface Paint {
  /** u, v of each triangle's three corners, 6 numbers per triangle; v runs up. */
  uv: Float32Array;
  /** Which of `pictures` each triangle has, or NO_PICTURE. */
  picture: Uint32Array;
  pictures: readonly PictureFile[];
}

type Painted = Pick<Part, "colors" | "paint" | "showColours" | "color" | "mesh">;

export const hasColours = (p: Pick<Part, "colors" | "paint">): boolean => !!p.colors || !!p.paint;
/** Whether the part is drawn with the colours of its file now. */
export const showsColours = (p: Pick<Part, "colors" | "paint" | "showColours">): boolean => hasColours(p) && p.showColours !== false;

export const NO_COLOURS = msg("The selected parts have no colours or pictures from a file");

/** View › Show texture and colour: on for the selected parts that have any, or off when it is on for all of them. */
export function nextShown(parts: readonly Part[], selection: readonly string[]): { ids: string[]; show: boolean } {
  const chosen = new Set(selection);
  const with_ = parts.filter((p) => chosen.has(p.id) && hasColours(p));
  return { ids: with_.map((p) => p.id), show: !with_.every(showsColours) };
}

// ---------------------------------------------------------------------------------------------
// Pictures

interface Decoded {
  bitmap: ImageBitmap;
  /** A small copy to read single colours from, first row at the bottom of the picture (v = 0). */
  pixels: { width: number; height: number; data: Uint8ClampedArray };
}

const decoded = new WeakMap<PictureFile, Decoded>();
/** Larger pictures are drawn scaled down to this many pixels a side: every graphics card takes that. */
const MOST_PIXELS = 4096;
const SMALL_PIXELS = 512;

/** The picture to draw, bottom row first; undefined while it is not decoded. */
export const bitmapOf = (p: PictureFile): ImageBitmap | undefined => decoded.get(p)?.bitmap;

async function decode(p: PictureFile): Promise<Decoded> {
  const bytes = Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: p.type });
  const plain = await createImageBitmap(blob);
  const { width, height } = plain;
  plain.close();
  const at = (most: number) => {
    const scale = Math.min(1, most / Math.max(width, height));
    const [w, h] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
    return createImageBitmap(blob, { imageOrientation: "flipY", premultiplyAlpha: "none", resizeWidth: w, resizeHeight: h, resizeQuality: "medium" });
  };
  const small = await at(SMALL_PIXELS);
  const canvas = new OffscreenCanvas(small.width, small.height);
  const context = canvas.getContext("2d")!;
  context.drawImage(small, 0, 0);
  const pixels = context.getImageData(0, 0, small.width, small.height);
  small.close();
  return { bitmap: await at(MOST_PIXELS), pixels };
}

/** Makes `pictures` drawable. Returns the ones that are damaged. */
export async function decodePictures(pictures: readonly PictureFile[]): Promise<Set<PictureFile>> {
  const bad = new Set<PictureFile>();
  for (const p of pictures) {
    if (decoded.has(p)) continue;
    try {
      decoded.set(p, await decode(p));
    } catch {
      bad.add(p);
    }
  }
  return bad;
}

/** For tests: a decoded picture without a browser. */
export function setDecoded(p: PictureFile, d: Decoded): void {
  decoded.set(p, d);
}

/** `paint` without the pictures in `bad`; undefined when no triangle has one left. */
export function withoutPictures(paint: Paint | undefined, bad: ReadonlySet<PictureFile>): Paint | undefined {
  if (!paint || !paint.pictures.some((p) => bad.has(p))) return paint;
  const picture = paint.picture.map((k) => (k !== NO_PICTURE && bad.has(paint.pictures[k]) ? NO_PICTURE : k));
  return picture.every((k) => k === NO_PICTURE) ? undefined : { ...paint, picture };
}

export const badPicturesText = (bad: ReadonlySet<PictureFile>): string =>
  tn("{names} is damaged and is not shown.", "{names} are damaged and are not shown.", bad.size, { names: [...bad].map((p) => `"${p.name}"`).join(", ") });

// ---------------------------------------------------------------------------------------------
// Colours

/** The r, g, b bytes of a colour such as "#a9b1bc". */
export const hexBytes = (color: string): [number, number, number] => {
  const n = parseInt(color.slice(1), 16);
  return Number.isNaN(n) ? [169, 177, 188] : [n >> 16, (n >> 8) & 255, n & 255];
};

const flat = new WeakMap<Paint, { key: unknown; colors: Uint8Array }>();

/**
 * One colour per triangle (r, g, b bytes): the picture's in the middle of the triangle, else the triangle's own, else
 * the part's. For lighter copies and files that cannot hold pictures. Undefined for a part without colours.
 */
export function flatColours(part: Pick<Painted, "colors" | "paint" | "color" | "mesh">): Uint8Array | undefined {
  const { paint, colors } = part;
  if (!paint) return colors;
  const key = colors ?? part.color;
  const hit = flat.get(paint);
  if (hit?.key === key) return hit.colors;
  const base = hexBytes(part.color);
  const out = colors ? new Uint8Array(colors) : new Uint8Array(paint.picture.length * 3);
  paint.picture.forEach((k, t) => {
    const pixels = k === NO_PICTURE ? undefined : decoded.get(paint.pictures[k])?.pixels;
    if (pixels) {
      const uv = paint.uv.subarray(6 * t, 6 * t + 6);
      const place = (a: number, size: number) => {
        const x = (a - Math.floor(a)) * size;
        return Math.min(size - 1, Math.floor(x));
      };
      const x = place((uv[0] + uv[2] + uv[4]) / 3, pixels.width);
      const y = place((uv[1] + uv[3] + uv[5]) / 3, pixels.height);
      const at = 4 * (y * pixels.width + x);
      out.set(pixels.data.subarray(at, at + 3), 3 * t);
    } else if (!colors) out.set(base, 3 * t);
  });
  flat.set(paint, { key, colors: out });
  return out;
}
