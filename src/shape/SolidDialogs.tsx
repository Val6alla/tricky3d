// The windows of Add perforation and Generate base plate. Each opens on the settings used last, also after a restart.
import { useState } from "react";
import { Dialog } from "../dialogs/Dialog";
import { CheckRow, NumberRow, SelectRow, within } from "../dialogs/fields";
import "../dialogs/transform.css";
import { loadSetting, saveSetting, useStore } from "../store";
import { runBasePlate, runPerforation } from "./session";
import type { BasePlateSettings, PerforationSettings, Side } from "./types";
import { msg, t } from "../texts";

type Fields<T> = { [K in keyof T]: T[K] extends number ? string : T[K] };

const PERFORATION: Fields<PerforationSettings> = { shape: "hexagon", size: "4", spacing: "6", staggered: true, wall: "1", sides: [[2, 1]], through: false };
const BASE_PLATE: Fields<BasePlateSettings> = { shape: "rectangle", thickness: "2", margin: "3", join: false, common: true, raise: false };

/** Settings kept under `key`, field by field when they are of the default's kind. */
function remembered<T extends object>(key: string, first: T): T {
  try {
    const kept = JSON.parse(loadSetting(key) ?? "{}") as Partial<T>;
    const out = { ...first };
    for (const k of Object.keys(first) as (keyof T)[]) {
      const v = kept[k];
      if (v !== undefined && typeof v === typeof first[k] && Array.isArray(v) === Array.isArray(first[k])) out[k] = v as T[keyof T];
    }
    return out;
  } catch {
    return first;
  }
}

const SIDES: readonly (readonly [string, Side])[] = [
  [msg("Top"), [2, 1]],
  [msg("Bottom"), [2, -1]],
  [msg("Front"), [1, -1]],
  [msg("Back"), [1, 1]],
  [msg("Left"), [0, -1]],
  [msg("Right"), [0, 1]],
];

/** The least spacing that keeps holes of `size` apart, as Rust checks it. */
export const leastSpacing = (shape: PerforationSettings["shape"], size: number): number => size * { round: 1, square: Math.SQRT2, hexagon: 2 / Math.sqrt(3) }[shape] + 0.1;

export function PerforationDialog({ onClose }: { onClose(): void }) {
  const [f, setF] = useState(() => remembered("tricky3d.perforation", PERFORATION));
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const size = within(f.size, 0.3, 200);
  const spacing = within(f.spacing, size === null ? 0 : leastSpacing(f.shape, size), 1000);
  const wall = within(f.wall, 0.1, 100);
  const has = (side: Side) => f.sides.some((s) => s[0] === side[0] && s[1] === side[1]);
  const ready = size !== null && spacing !== null && wall !== null && f.sides.length > 0;
  function ok() {
    if (!ready) return;
    saveSetting("tricky3d.perforation", JSON.stringify(f));
    onClose();
    void runPerforation({ ...f, size, spacing, wall });
  }
  return (
    <Dialog title={t("Add perforation")} onClose={onClose} onOk={ok} okDisabled={!ready} className="dlg-arrange">
      <SelectRow label={t("Hole")} value={f.shape} options={[["round", t("Round")], ["hexagon", t("Hexagon")], ["square", t("Square")]]} onChange={(shape) => set({ shape })} />
      <NumberRow label={t("Size across")} value={f.size} bad={size === null} onChange={(v) => set({ size: v })} />
      <NumberRow label={t("Hole to hole")} value={f.spacing} bad={spacing === null} title={t("From the middle of one hole to the middle of the next")} onChange={(v) => set({ spacing: v })} />
      <NumberRow label={t("Least wall")} value={f.wall} bad={wall === null} title={t("Material left between a hole and the edges of the wall")} onChange={(v) => set({ wall: v })} />
      <CheckRow label={t("Shift every other row")} checked={f.staggered} onChange={(staggered) => set({ staggered })} />
      <div className="tf-row" role="group" aria-label={t("Sides")}>
        {SIDES.map(([label, side]) => (
          <CheckRow key={label} label={t(label)} checked={has(side)} onChange={(on) => set({ sides: on ? [...f.sides, side] : f.sides.filter((s) => s[0] !== side[0] || s[1] !== side[1]) })} />
        ))}
      </div>
      <CheckRow label={t("Through the whole part")} help={t("Off: only through the first wall, into the cavity of a hollow part.")} checked={f.through} onChange={(through) => set({ through })} />
      <p className="dlg-note">{t("Holes that would reach the edge of a wall are left out. A solid part gets them right through.")}</p>
    </Dialog>
  );
}

export function BasePlateDialog({ onClose }: { onClose(): void }) {
  const several = useStore((s) => s.selection.length > 1);
  const [f, setF] = useState(() => remembered("tricky3d.basePlate", BASE_PLATE));
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const thickness = within(f.thickness, 0.2, 100);
  const margin = within(f.margin, 0.1, 500);
  const ready = thickness !== null && margin !== null;
  function ok() {
    if (!ready) return;
    saveSetting("tricky3d.basePlate", JSON.stringify(f));
    onClose();
    void runBasePlate({ ...f, thickness, margin });
  }
  return (
    <Dialog title={t("Generate base plate")} onClose={onClose} onOk={ok} okDisabled={!ready} className="dlg-arrange">
      <SelectRow label={t("Shape")} value={f.shape} options={[["rectangle", t("Rectangle")], ["round", t("Round")], ["outline", t("Following the parts")]]} onChange={(shape) => set({ shape })} />
      <NumberRow label={t("Thickness")} value={f.thickness} bad={thickness === null} onChange={(v) => set({ thickness: v })} />
      <NumberRow label={t("Past the parts")} value={f.margin} bad={margin === null} title={t("How far the plate reaches past the parts on every side")} onChange={(v) => set({ margin: v })} />
      {several && <CheckRow label={t("One plate under all of them")} checked={f.common} onChange={(common) => set({ common })} />}
      <CheckRow label={t("Join it with the parts")} help={t("Off: the plate is a part of its own.")} checked={f.join} onChange={(join) => set({ join })} />
      <CheckRow label={t("Raise the parts onto the plate")} help={t("Off: the parts stay where they are and the plate lies below them.")} checked={f.raise} onChange={(raise) => set({ raise })} />
    </Dialog>
  );
}
