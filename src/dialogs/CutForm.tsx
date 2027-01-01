import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { sceneBounds, useClip, type ClipAxis, type CutScope } from "../clip";
import { pickCutPlane, useCutPreview } from "../cutPreview";
import type { Bounds } from "../mesh";
import { cutTargets, runCut } from "../ops/meshOps";
import { axisCutPlane, centreAlong, enabledCutPlanes, type AxisName, type PlaneChoice } from "../ops/planes";
import type { CutOptions, CutPlane } from "../ops/types";
import { runJointCut, type Joint } from "../shape/session";
import { useStore } from "../store";
import { formatField, groupBox, MAX_MM, parseField, stepField } from "../transformTools";
import { useUi } from "../ui";
import { CheckRow, NumberRow, Section, SelectRow, within } from "./fields";
import { useRefusal } from "./refusal";
import { ToolForm } from "./ToolForm";
import { msg, t } from "../texts";

const AXES: { value: AxisName; label: string }[] = [
  { value: "x", label: "X" },
  { value: "y", label: "Y" },
  { value: "z", label: "Z" },
];

/** What the fields hold. */
export interface CutFields {
  /** The clip plane picked in the list; only read while clip planes are on. */
  picked: ClipAxis | null;
  axis: AxisName;
  /** Position field text, or null while untouched: the centre of the box on `axis`, unrounded, so it follows the scope. */
  position: string | null;
  cap: boolean;
  separate: boolean;
  /** "Separate cut parts by" distance text. */
  gap: string;
  /** Distance text of a plane picked on the parts, mm along its normal. */
  distance: string;
  /** Null while Pins or a groove is off. */
  pins: PinFields | null;
}

/** What the fields of Pins or a groove hold. The clearance, the least wall and the side serve pins and grooves alike. */
export interface PinFields {
  shape: "round" | "square" | "groove";
  spread: "count" | "spacing";
  count: string;
  spacing: string;
  diameter: string;
  length: string;
  clearance: string;
  wall: string;
  /** The ridge's, for a groove. */
  width: string;
  height: string;
  swap: boolean;
}

/** Fit for small resin prints. */
export const DEFAULT_PINS: PinFields = { shape: "round", spread: "count", count: "2", spacing: "20", diameter: "3", length: "4", clearance: "0.1", wall: "0.8", width: "2", height: "1.5", swap: false };

const PIN_LIMITS = {
  count: [1, 200, msg("a number of pins")],
  spacing: [1, 10_000, msg("a spacing")],
  diameter: [0.5, 100, msg("a diameter")],
  length: [0.5, 200, msg("a length")],
  clearance: [0, 5, msg("a clearance")],
  wall: [0.2, 100, msg("a least wall")],
  width: [0.5, 100, msg("a width")],
  height: [0.5, 200, msg("a height")],
} as const;
export type PinNumber = keyof typeof PIN_LIMITS;

const GROOVE_FIELDS: readonly PinNumber[] = ["width", "height", "clearance", "wall"];

/** The fields that count for what is chosen; the others are not shown. */
const usedFields = (f: PinFields): readonly PinNumber[] => (f.shape === "groove" ? GROOVE_FIELDS : [f.spread, "diameter", "length", "clearance", "wall"]);

/** The pins or the groove the fields ask for, or the first field that is wrong and why. */
export function checkPins(f: PinFields): Joint | { problem: string; bad: PinNumber } {
  const values = {} as Record<PinNumber, number>;
  for (const key of Object.keys(PIN_LIMITS) as PinNumber[]) {
    const [lo, hi, what] = PIN_LIMITS[key];
    const v = usedFields(f).includes(key) ? within(f[key], lo, hi) : lo;
    if (v === null || (key === "count" && !Number.isInteger(v))) return { problem: key === "count" ? t("Enter {what} from {lo} to {hi}.", { what: t(what), lo, hi }) : t("Enter {what} from {lo} to {hi} mm.", { what: t(what), lo, hi }), bad: key };
    values[key] = v;
  }
  const { count, spacing, diameter, length, clearance, wall, width, height } = values;
  if (f.shape === "groove") return { groove: { width, height, clearance, wall, swap: f.swap } };
  return { pins: { count: f.spread === "count" ? count : null, spacing, diameter, length, clearance, wall, square: f.shape === "square", swap: f.swap } };
}

export const defaultCutFields = (planes: readonly PlaneChoice[]): CutFields => ({
  // One plane on is the plane to cut with; with several the user has to say which.
  picked: planes.length === 1 ? planes[0].axis : null,
  axis: "z",
  position: null,
  cap: true,
  separate: false,
  gap: "5",
  distance: "0",
  pins: null,
});

export interface CutCheck {
  /** What Cut runs; null keeps it disabled. */
  options: (CutOptions & { joint?: Joint }) | null;
  /** The plane to preview, also while a field below it is wrong. */
  plane: CutPlane | null;
  /** Why Cut is disabled. Null when it is enabled, or when the plane list's own note says why. */
  problem: string | null;
  /** The field the problem is in. */
  bad: "position" | "gap" | "distance" | PinNumber | null;
}

/** The Position field as shown: what was typed, else the box centre on the axis. */
export const positionText = (f: CutFields, box: Bounds) => f.position ?? formatField(centreAlong(f.axis, box));

/**
 * What Cut would run, or why it cannot. `planes` are the enabled clip planes: with any on, the cut
 * uses the one picked; with none, the axis and position. `targets` is how many parts the scope gives.
 */
export function checkCut(f: CutFields, planes: readonly PlaneChoice[], box: Bounds, scope: CutScope, targets: number, picked: CutPlane | null = null): CutCheck {
  const fail = (problem: string, bad: CutCheck["bad"], plane: CutPlane | null = null): CutCheck => ({ options: null, plane, problem, bad });
  let plane: CutPlane | null;
  if (picked) {
    const distance = parseField(f.distance);
    if (!Number.isFinite(distance) || Math.abs(distance) > MAX_MM) return fail(t("Enter a number for the distance."), "distance");
    plane = { normal: picked.normal, offset: picked.offset + distance };
  } else if (planes.length) {
    plane = planes.find((p) => p.axis === f.picked)?.plane ?? null;
  } else {
    const position = f.position === null ? centreAlong(f.axis, box) : parseField(f.position);
    if (!Number.isFinite(position)) return fail(t("Enter a number for the position."), "position");
    if (Math.abs(position) > MAX_MM) return fail(t("Enter a position from -{max} to {max} mm.", { max: MAX_MM }), "position");
    plane = axisCutPlane(f.axis, position);
  }
  const gap = f.separate ? parseField(f.gap) : 0;
  if (f.separate && !(gap > 0 && gap <= MAX_MM)) return fail(t("Enter a distance greater than 0 and up to {max} mm.", { max: MAX_MM }), "gap", plane);
  const joint = f.pins && checkPins(f.pins);
  if (joint && "problem" in joint) return fail(joint.problem, joint.bad, plane);
  if (targets === 0) {
    const why = scope === "selected" ? t("Select a shown, unlocked part to cut.") : t("There are no shown, unlocked parts to cut.");
    return fail(why, null, plane);
  }
  if (!plane) return { options: null, plane, problem: null, bad: null };
  return { options: { plane, scope, cap: f.cap || joint !== null, gap, ...(joint ? { joint } : {}) }, plane, problem: null, bad: null };
}

const planeKeyOf = (plane: CutPlane | null) => (plane ? `${plane.normal.join()} ${plane.offset}` : "");

/** The Plane cut tab: the plane, which parts, capping and separation. Cut runs it and leaves the tab open. */
export function CutPanel() {
  const parts = useStore((s) => s.parts);
  const selection = useStore((s) => s.selection);
  const platform = useStore((s) => s.platform);
  const rows = useClip((s) => s.rows);
  const customNormal = useClip((s) => s.customNormal);
  const scope = useClip((s) => s.cutScope);
  // The clip panel's range box, so each listed plane sits where its slider shows it.
  const scene = useMemo(() => sceneBounds(platform, parts), [platform, parts]);
  const planes = useMemo(() => enabledCutPlanes({ rows, customNormal }, scene), [rows, customNormal, scene]);
  // cutTargets reads the store itself; parts and selection are listed so the targets follow it.
  const targets = useMemo(() => cutTargets(scope), [scope, parts, selection]);
  const box = useMemo(() => groupBox(targets) ?? scene, [targets, scene]);
  return <CutForm planes={planes} box={box} scope={scope} targets={targets.length} />;
}

export interface CutFormProps {
  /** The enabled clip planes; with none the form asks for an axis and a position. */
  planes: readonly PlaneChoice[];
  /** World box of the parts the cut acts on, else the scene: the default position and the preview's extent. */
  box: Bounds;
  scope: CutScope;
  /** How many parts the cut would act on. */
  targets: number;
}

export function CutForm({ planes, box, scope, targets }: CutFormProps) {
  const [fields, setFields] = useState(() => defaultCutFields(planes));
  const picked = useCutPreview((c) => c.picked);
  const viewTool = useUi((u) => u.viewTool);
  const check = checkCut(fields, planes, box, scope, targets, picked);
  const partsNow = useStore((s) => s.parts);
  const selection = useStore((s) => s.selection);
  const [refused, setRefused] = useRefusal(fields, planeKeyOf(check.plane), scope, partsNow, selection);
  const titleId = useId();
  const radioName = useId();
  const pickNoteId = useId();
  const positionId = useId();
  const capHelpId = useId();
  const problemId = useId();
  const positionRef = useRef<HTMLInputElement>(null);

  const edit = (patch: Partial<CutFields>) => setFields((f) => ({ ...f, ...patch }));

  // The position is what one usually changes.
  useEffect(() => {
    positionRef.current?.focus();
    positionRef.current?.select();
  }, []);

  // The viewport previews the plane while the tab is open, and drops it however the tab closes.
  // Keyed on the plane's numbers (planeKey stands for plane): checkCut builds a new object on every render.
  const plane = check.plane;
  const planeKey = planeKeyOf(plane);
  useEffect(() => {
    useCutPreview.getState().setPlane(plane, box);
    return () => useCutPreview.getState().setPlane(null);
  }, [planeKey, box]);

  function execute() {
    if (!check.options) return;
    // The next cut starts at the centre of what this one leaves selected.
    edit({ position: null });
    const { joint, plane, scope, gap } = check.options;
    if (joint) void runJointCut(plane, scope, gap, joint).then((made) => setRefused(made.refused));
    else void runCut(check.options).then(setRefused);
  }

  /** Up / Down step the position by 1 mm, with Shift by 10, moving the preview. */
  function stepPosition(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    const next = stepField(e.currentTarget.value, (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
    if (next === null) return;
    e.preventDefault();
    edit({ position: next });
  }

  // The plane picked on the parts is dropped with the tab.
  useEffect(
    () => () => {
      useCutPreview.setState({ picked: null, points: [] });
      const { viewTool, setViewTool } = useUi.getState();
      if (viewTool === "cut-points" || viewTool === "cut-face") setViewTool(null);
    },
    [],
  );

  const editPins = (patch: Partial<PinFields>) => setFields((f) => ({ ...f, pins: f.pins && { ...f.pins, ...patch } }));
  const pinRow = (key: PinNumber, label: string, title?: string) =>
    fields.pins && <NumberRow label={label} unit={key === "count" ? "" : "mm"} value={fields.pins[key]} bad={check.bad === key} title={title} onChange={(v) => editPins({ [key]: v })} />;

  const describe = (field: CutCheck["bad"]) => (check.bad === field ? problemId : undefined);

  return (
    <ToolForm onApply={execute} applyLabel={t("Cut")} applyDisabled={!check.options}>
      <section className="dlg-section" aria-labelledby={titleId}>
        <h3 id={titleId} className="dlg-section-title">
          {t("Plane")}
        </h3>
        {picked ? (
          <>
            <NumberRow label={t("Distance")} value={fields.distance} bad={check.bad === "distance"} title={t("How far the plane is moved from where it was picked.")} onChange={(distance) => edit({ distance })} />
            <button type="button" className="clip-btn" onClick={() => useCutPreview.setState({ picked: null })}>
              {t("Drop the picked plane")}
            </button>
          </>
        ) : planes.length > 0 ? (
          <>
            {planes.length > 1 && (
              <p id={pickNoteId} className="dlg-note">
                {t("Several clip planes are on. Pick the one to cut with.")}
              </p>
            )}
            <div className="dlg-choices" role="radiogroup" aria-labelledby={titleId} aria-describedby={planes.length > 1 ? pickNoteId : undefined}>
              {planes.map((p) => (
                <label key={p.axis} className="dlg-check">
                  <input type="radio" name={radioName} checked={fields.picked === p.axis} onChange={() => edit({ picked: p.axis })} />
                  <span className="dlg-check-label">{t(p.label)}</span>
                </label>
              ))}
            </div>
          </>
        ) : (
          <>
            <label className="tf-row">
              <span className="dlg-label">{t("Axis")}</span>
              <select
                className="dlg-input dlg-select"
                value={fields.axis}
                // A new axis starts at the centre of the parts along it.
                onChange={(e) => edit({ axis: AXES.find((a) => a.value === e.target.value)?.value ?? "z", position: null })}
              >
                {AXES.map((a) => (
                  <option key={a.value} value={a.value}>
                    {t(a.label)}
                  </option>
                ))}
              </select>
            </label>
            <div className="tf-row">
              <label className="dlg-label" htmlFor={positionId}>
                {t("Position")} <span className="dlg-unit">mm</span>
              </label>
              <input
                ref={positionRef}
                id={positionId}
                className="dlg-input tf-num"
                type="text"
                inputMode="decimal"
                spellCheck={false}
                autoComplete="off"
                value={positionText(fields, box)}
                aria-invalid={check.bad === "position" || undefined}
                aria-describedby={describe("position")}
                onChange={(e) => edit({ position: e.target.value })}
                onKeyDown={stepPosition}
              />
            </div>
          </>
        )}
        <div className="fc-shapes" role="group" aria-label={t("Pick the plane on a part")}>
          <button type="button" className={`clip-btn${viewTool === "cut-points" ? " clip-btn-primary" : ""}`} aria-pressed={viewTool === "cut-points"} title={t("Click three points on a part: the plane goes through them.")} onClick={() => pickCutPlane("cut-points")}>
            {t("Through 3 points")}
          </button>
          <button type="button" className={`clip-btn${viewTool === "cut-face" ? " clip-btn-primary" : ""}`} aria-pressed={viewTool === "cut-face"} title={t("Click a face of a part: the plane lies along it, moved into the part by the distance.")} onClick={() => pickCutPlane("cut-face")}>
            {t("Along a face")}
          </button>
        </div>
      </section>
      <label className="tf-row">
        <span className="dlg-label">{t("Scope")}</span>
        <select
          className="dlg-input dlg-select"
          value={scope}
          onChange={(e) => useClip.getState().setCutScope(e.target.value === "all" ? "all" : "selected")}
        >
          <option value="selected">{t("Cut selected parts")}</option>
          <option value="all">{t("Cut all parts")}</option>
        </select>
      </label>
      <label className="dlg-check">
        <input type="checkbox" checked={fields.cap || fields.pins !== null} disabled={fields.pins !== null} aria-describedby={capHelpId} onChange={(e) => edit({ cap: e.target.checked })} />
        <span>
          <span className="dlg-check-label">{t("Close cut surfaces")}</span>
          <span id={capHelpId} className="dlg-help">
            {t("Fill the cut so each piece is a closed solid.")}
          </span>
        </span>
      </label>
      <div className="dlg-cut-gap">
        <label className="dlg-check">
          <input type="checkbox" checked={fields.separate} onChange={(e) => edit({ separate: e.target.checked })} />
          <span className="dlg-check-label">{t("Separate cut parts by")}</span>
        </label>
        <input
          className="dlg-input tf-num"
          type="text"
          inputMode="decimal"
          spellCheck={false}
          autoComplete="off"
          aria-label={t("Separation in mm")}
          value={fields.gap}
          disabled={!fields.separate}
          aria-invalid={check.bad === "gap" || undefined}
          aria-describedby={describe("gap")}
          onChange={(e) => edit({ gap: e.target.value })}
        />
        <span className="dlg-unit">mm</span>
      </div>
      <CheckRow label={t("Pins or a groove")} help={t("Pins or a ridge on one cut surface and matching holes or a groove in the other, where the part has room for them.")} checked={fields.pins !== null} onChange={(on) => edit({ pins: on ? DEFAULT_PINS : null })} />
      {fields.pins && (
        <Section title={fields.pins.shape === "groove" ? t("Groove") : t("Pins")}>
          <SelectRow label={t("Shape")} value={fields.pins.shape} options={[["round", t("Round pins")], ["square", t("Square pins")], ["groove", t("Groove")]]} onChange={(shape) => editPins({ shape })} />
          {fields.pins.shape === "groove" ? (
            <>
              {pinRow("width", t("Width"), t("Across the ridge. It runs along the longest straight wall, as far as it fits, and one in each other long wall of a hollow part."))}
              {pinRow("height", t("Height"), t("How far the ridge stands out of the cut surface."))}
              {pinRow("clearance", t("Clearance"), t("Between ridge and groove, on every side, at the ends and at the top."))}
              {pinRow("wall", t("Least wall"), t("The least material left round the ridge and the groove."))}
              <CheckRow label={t("Ridge on the other piece")} checked={fields.pins.swap} onChange={(swap) => editPins({ swap })} />
            </>
          ) : (
            <>
              <SelectRow label={t("Spread")} value={fields.pins.spread} options={[["count", t("Number of pins")], ["spacing", t("Spacing")]]} onChange={(spread) => editPins({ spread })} />
              {fields.pins.spread === "count" ? pinRow("count", t("Pins per part")) : pinRow("spacing", t("Spacing"))}
              {pinRow("diameter", fields.pins.shape === "square" ? t("Width") : t("Diameter"))}
              {pinRow("length", t("Length"), t("How far a pin stands out of the cut surface."))}
              {pinRow("clearance", t("Clearance"), t("Between pin and hole, on every side and at the end."))}
              {pinRow("wall", t("Least wall"), t("A pin or hole that would leave less material than this around it is left out."))}
              <CheckRow label={t("Pins on the other piece")} checked={fields.pins.swap} onChange={(swap) => editPins({ swap })} />
            </>
          )}
        </Section>
      )}
      {check.problem &&
        (check.bad ? (
          <p id={problemId} className="dlg-error" role="alert">
            {check.problem}
          </p>
        ) : (
          <p id={problemId} className="dlg-note" role="status">
            {check.problem}
          </p>
        ))}
      {refused && (
        <p className="dlg-error" role="alert">
          {refused}
        </p>
      )}
    </ToolForm>
  );
}
