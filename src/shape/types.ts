// Shapes shared with src-tauri/src/jobs/solids.rs and the tools under src-tauri/src/ops. Millimetres, world space.
import type { Vec3 } from "../store";

export interface PinSettings {
  /** So many pins per part; null spreads them `spacing` apart. */
  count: number | null;
  spacing: number;
  diameter: number;
  /** How far a pin stands out of the cut surface. */
  length: number;
  /** Between pin and hole, on every side and at the end. */
  clearance: number;
  square: boolean;
  /** The least material left round pins and holes. */
  wall: number;
  /** Pins on the piece above the plane instead of the one below. */
  swap: boolean;
}

export interface GrooveSettings {
  width: number;
  /** How far the ridge stands out of the cut surface. */
  height: number;
  /** Between ridge and groove, on every side, at the ends and at the top. */
  clearance: number;
  /** The least material left round the ridge and the groove. */
  wall: number;
  /** The ridge on the piece above the plane instead of the one below. */
  swap: boolean;
}

/** An outline in the plane of `u` and `v` through `at`; the cut runs along `u × v`, the way one looks. */
export interface Outline {
  outline: [number, number][];
  at: Vec3;
  u: Vec3;
  v: Vec3;
}

export interface FreeCutSettings extends Outline {
  /** From the nearest point of the part inside the outline; null cuts through. */
  depth: number | null;
  gap: number;
}

/** A side of the part by the axis it faces and which way. */
export type Side = [axis: 0 | 1 | 2, way: 1 | -1];

export interface PerforationSettings {
  shape: "round" | "square" | "hexagon";
  /** Across the hole; a hexagon's between two flat sides. */
  size: number;
  /** Between the middles of neighbouring holes. */
  spacing: number;
  /** Every other row half a step along. */
  staggered: boolean;
  /** The least material between a hole and the wall's edges. */
  wall: number;
  sides: Side[];
  /** On through every wall; else only the first one, into the cavity. */
  through: boolean;
}

export interface BasePlateSettings {
  shape: "rectangle" | "round" | "outline";
  thickness: number;
  /** How far the plate reaches past the parts. */
  margin: number;
  /** One solid with the parts; else a part of its own. */
  join: boolean;
  /** One plate under all the parts. */
  common: boolean;
  /** Raise the parts so the plate stands where they stood. */
  raise: boolean;
}

export type ShapeTool =
  | { type: "pins"; normal: Vec3; offset: number; gap: number; pins: PinSettings }
  | { type: "groove"; normal: Vec3; offset: number; gap: number; groove: GrooveSettings }
  | ({ type: "free-cut" } & FreeCutSettings)
  | ({ type: "perforation" } & PerforationSettings)
  | ({ type: "base-plate" } & BasePlateSettings);

export interface ShapeProgress {
  job: number;
  /** 0..1 */
  fraction: number;
}
