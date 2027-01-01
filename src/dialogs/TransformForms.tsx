import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { scaleAbout, translationMatrix, type Axis } from "../matrix";
import { centreOf, type Bounds } from "../mesh";
import { useStore, type TransformMode, type Vec3 } from "../store";
import {
  applyScale,
  centreOnPlatform,
  placeOnPlatform,
  boxSize,
  checkScale,
  formatField as format,
  groupBox,
  leftOutParts,
  MAX_MM,
  moveToDelta,
  parseField as parse,
  proportionalSizes,
  refPoint,
  rotateDelta,
  stepField,
  transformParts,
  transformTargets,
  type RefPoint,
  type Targets,
} from "../transformTools";
import { ToolForm } from "./ToolForm";
import { msg, t, tn } from "../texts";

const AXES = ["X", "Y", "Z"] as const;
const AXIS_IDS = [0, 1, 2] as const;
const MAX_DEGREES = 360;

/** Text of a number field. `exact` is the unrounded value it was filled with; it counts until the user edits the field. */
interface Field {
  text: string;
  exact?: number;
}

const filled = (v: number): Field => ({ text: format(v), exact: v });
const typed = (text: string): Field => ({ text });

/** The number a field stands for: its exact fill value while untouched, so OK without edits moves nothing by rounding. */
function valueOf(f: Field): number {
  return f.exact ?? parse(f.text);
}

const replaceAt = <T,>(list: T[], i: number, item: T) => list.map((old, j) => (j === i ? item : old));

const inRange = (v: number, min: number, max: number) => Number.isFinite(v) && v >= min && v <= max;

/** Focuses and selects the main number field when the tab opens. */
function useInitialFocus(ref: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [ref]);
}

interface FormProps {
  /** The parts Apply acts on. */
  ids: readonly string[];
  /** Their combined world box, kept current while the panel is open. */
  box: Bounds;
  summary: ReactNode;
}

/** Numbers that tell two boxes apart, so a form refills its fields when the parts moved or others were selected. */
const boxKey = (box: Bounds) => [...box.min, ...box.max].join();

/** Numeric Move / Rotate / Scale for the selection's shown, unlocked parts, as a group about their combined box. */
export function TransformPanel({ mode }: { mode: TransformMode }) {
  const parts = useStore((s) => s.parts);
  const selection = useStore((s) => s.selection);
  const targets = useMemo(() => transformTargets({ parts, selection }), [parts, selection]);
  const box = useMemo(() => groupBox(targets.parts), [targets]);
  const summary = <Summary selected={selection.length} targets={targets} box={box} />;
  if (!box) {
    return (
      <ToolForm onApply={() => {}} applyDisabled>
        {summary}
        <p className="dlg-note">{t("Select a shown, unlocked part first.")}</p>
      </ToolForm>
    );
  }
  const ids = targets.parts.map((p) => p.id);
  // Keyed on the parts, so values typed for one selection never land on another.
  const props = { ids, box, summary };
  if (mode === "translate") return <MoveForm key={ids.join()} {...props} />;
  if (mode === "rotate") return <RotateForm key={ids.join()} {...props} />;
  return <ScaleForm key={`${ids.join()} ${boxKey(box)}`} {...props} />;
}

function Summary({ selected, targets, box }: { selected: number; targets: Targets; box: Bounds | null }) {
  const parts = selected === 1 ? t("1 part selected") : t("{n} parts selected", { n: selected });
  const out = targets.hidden + targets.locked;
  const left = out === 0 ? "" : ` · ${tn("{parts} is left out", "{parts} are left out", out, { parts: leftOutParts(targets) })}`;
  return (
    <section className="dlg-section" aria-label={t("Selected parts")}>
      <h3 className="dlg-section-title">{t("Selected parts")}</h3>
      <p className="dlg-muted">
        {parts}
        {left}
      </p>
      {box && (
        <div className="tf-table">
          <span />
          {AXES.map((a) => (
            <span key={a} className="tf-th">
              {a}
            </span>
          ))}
          <span className="dlg-label">
            {t("Position")} <span className="dlg-unit">mm</span>
          </span>
          {box.min.map((v, i) => (
            <span key={i} className="tf-val">
              {format(v)}
            </span>
          ))}
          <span className="dlg-label">
            {t("Size")} <span className="dlg-unit">mm</span>
          </span>
          {boxSize(box).map((v, i) => (
            <span key={i} className="tf-val">
              {format(v)}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

interface Option<T> {
  value: T;
  label: ReactNode;
  className?: string;
}

/** A row of buttons of which exactly one is pressed. */
function Segmented<T extends string | number>(props: { label: string; value: T; options: Option<T>[]; onChange(value: T): void }) {
  return (
    <div className="tf-seg" role="group" aria-label={t(props.label)}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={o.className ? `tf-seg-btn ${o.className}` : "tf-seg-btn"}
          aria-pressed={o.value === props.value}
          onClick={() => props.onChange(o.value)}
        >
          {typeof o.label === "string" ? t(o.label) : o.label}
        </button>
      ))}
    </div>
  );
}

interface NumberInputProps {
  /** Accessible name; leave it out when a <label htmlFor={id}> names the field. */
  label?: string;
  id?: string;
  value: string;
  onChange(text: string): void;
  invalid?: boolean;
  errorId?: string;
  disabled?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  className?: string;
}

/** A number typed as text (see parseField): Up / Down step it by 1, with Shift by 10. */
function NumberInput({ label, id, value, onChange, invalid, errorId, disabled, inputRef, className }: NumberInputProps) {
  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    const next = stepField(value, (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
    if (next === null) return;
    e.preventDefault();
    onChange(next);
  }

  return (
    <input
      ref={inputRef}
      id={id}
      className={className ? `dlg-input tf-num ${className}` : "dlg-input tf-num"}
      type="text"
      inputMode="decimal"
      spellCheck={false}
      autoComplete="off"
      aria-label={label}
      value={value}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? errorId : undefined}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}

function ErrorText({ id, error }: { id: string; error: string | null }) {
  if (!error) return null;
  return (
    <p id={id} className="dlg-error" role="alert">
      {error}
    </p>
  );
}

// Move -----------------------------------------------------------------------------------------

/** What the X, Y and Z fields mean: distances, or where the box's corner or its centre goes. */
type MoveKind = "by" | RefPoint;

const MOVE_KINDS: { value: MoveKind; label: string; help: string }[] = [
  { value: "by", label: msg("Relative translation"), help: msg("Distances to move the selection along each axis.") },
  { value: "min", label: msg("Absolute translation"), help: msg("The lowest corner of the selection's box goes to this point. Z 0 puts it on the platform.") },
  { value: "centre", label: msg("Absolute translation on part centre"), help: msg("The centre of the selection's box goes to this point.") },
];

/** Kept while the app runs, so the way of moving picked once stays picked. */
let lastMoveKind: MoveKind = "by";

function MoveForm({ ids, box, summary }: FormProps) {
  const [kind, setKind] = useState(lastMoveKind);
  const start = (k: MoveKind) => (k === "by" ? [0, 0, 0] : refPoint(box, k)).map(filled);
  const [fields, setFields] = useState(() => start(kind));
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const radioName = useId();
  const first = useRef<HTMLInputElement>(null);
  useInitialFocus(first);

  // Absolute fields show where the parts are, also after Apply, a gizmo drag or undo moved them.
  const key = boxKey(box);
  const [shown, setShown] = useState(key);
  if (shown !== key) {
    setShown(key);
    if (kind !== "by") setFields(start(kind));
  }

  function switchKind(next: MoveKind) {
    lastMoveKind = next;
    setKind(next);
    setFields(start(next));
    setError(null);
  }

  function edit(i: number, text: string) {
    setFields((f) => replaceAt(f, i, typed(text)));
    setError(null);
  }

  function ok() {
    const v = fields.map(valueOf) as Vec3;
    if (!v.every((x) => Number.isFinite(x))) {
      setError(t("Enter a number for X, Y and Z."));
      return;
    }
    if (v.some((x) => Math.abs(x) > MAX_MM)) {
      setError(t("Enter values from -{max} to {max} mm.", { max: MAX_MM }));
      return;
    }
    transformParts(ids, kind === "by" ? translationMatrix(v) : moveToDelta(box, kind, v), msg("Move"));
  }

  /** The box's corner or centre to X 0, Y 0, at the height it is. */
  function toLeftFront(ref: RefPoint) {
    transformParts(ids, moveToDelta(box, ref, [0, 0, refPoint(box, ref)[2]]), msg("Move"));
  }

  return (
    <ToolForm onApply={ok}>
      {summary}
      <div role="radiogroup" aria-label={t("How to move")} className="dlg-choices">
        {MOVE_KINDS.map((k) => (
          <label key={k.value} className="dlg-check">
            <input type="radio" name={radioName} checked={kind === k.value} onChange={() => switchKind(k.value)} />
            <span className="dlg-check-label">{t(k.label)}</span>
          </label>
        ))}
      </div>
      <div className="dlg-grid-3">
        {AXES.map((axis, i) => (
          <label key={axis} className="dlg-field">
            <span className="dlg-label">
              {axis} <span className="dlg-unit">mm</span>
            </span>
            <NumberInput
              label={axis}
              value={fields[i].text}
              onChange={(text) => edit(i, text)}
              invalid={!!error && !inRange(valueOf(fields[i]), -MAX_MM, MAX_MM)}
              errorId={errorId}
              inputRef={i === 0 ? first : undefined}
            />
          </label>
        ))}
      </div>
      <p className="dlg-help tf-help">{t(MOVE_KINDS.find((k) => k.value === kind)?.help ?? "")}</p>
      <ErrorText id={errorId} error={error} />
      <section className="dlg-section" aria-label={t("Quick actions")}>
        <h3 className="dlg-section-title">{t("Quick actions")}</h3>
        <div className="tf-quick">
          <button type="button" className="dlg-btn" onClick={() => toLeftFront("min")} title={t("The box's left front corner goes to X 0, Y 0; Z stays.")}>
            {t("To left/front")}
          </button>
          <button type="button" className="dlg-btn" onClick={() => toLeftFront("centre")} title={t("The box's centre goes to X 0, Y 0; Z stays.")}>
            {t("Centre to left/front")}
          </button>
          <button type="button" className="dlg-btn" onClick={placeOnPlatform} title={t("Each part goes down or up until it rests on the platform.")}>
            {t("To platform")}
          </button>
          <button type="button" className="dlg-btn" onClick={centreOnPlatform} title={t("The selection goes to the middle of the platform; Z stays.")}>
            {t("To platform centre")}
          </button>
        </div>
      </section>
    </ToolForm>
  );
}

// Rotate ---------------------------------------------------------------------------------------

type Pivot = "centre" | "origin";

const QUICK_ANGLES = [
  { degrees: -90, label: "−90°" },
  { degrees: 90, label: "+90°" },
  { degrees: 180, label: "180°" },
];

function RotateForm({ ids, box, summary }: FormProps) {
  const [axis, setAxis] = useState<Axis>(2);
  const [angle, setAngle] = useState("90");
  const [pivot, setPivot] = useState<Pivot>("centre");
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const angleId = useId();
  const angleRef = useRef<HTMLInputElement>(null);
  useInitialFocus(angleRef);

  function editAngle(text: string) {
    setAngle(text);
    setError(null);
  }

  function ok() {
    const degrees = parse(angle);
    if (!Number.isFinite(degrees) || Math.abs(degrees) > MAX_DEGREES) {
      setError(t("Enter an angle from -{max} to {max}°.", { max: MAX_DEGREES }));
      return;
    }
    const centre: Vec3 = pivot === "centre" ? centreOf(box) : [0, 0, 0];
    transformParts(ids, rotateDelta(axis, degrees, centre), msg("Rotate"));
  }

  return (
    <ToolForm onApply={ok}>
      {summary}
      <div className="tf-row">
        <span className="dlg-label">{t("Axis")}</span>
        <Segmented<Axis>
          label={t("Axis")}
          value={axis}
          options={AXIS_IDS.map((i) => ({ value: i, label: AXES[i], className: `tf-axis tf-axis-${AXES[i].toLowerCase()}` }))}
          onChange={setAxis}
        />
      </div>
      <div className="tf-row">
        <label className="dlg-label" htmlFor={angleId}>
          {t("Angle")}
        </label>
        <div className="tf-inline">
          <span className="tf-with-unit">
            <NumberInput
              id={angleId}
              inputRef={angleRef}
              className="tf-angle"
              value={angle}
              onChange={editAngle}
              invalid={!!error}
              errorId={errorId}
            />
            <span className="dlg-unit">°</span>
          </span>
          <span className="tf-chips">
            {QUICK_ANGLES.map((q) => (
              <button
                key={q.degrees}
                type="button"
                className="tf-chip"
                aria-label={t("{n} degrees", { n: q.degrees })}
                onClick={() => {
                  editAngle(String(q.degrees));
                  angleRef.current?.focus();
                }}
              >
                {t(q.label)}
              </button>
            ))}
          </span>
        </div>
      </div>
      <label className="tf-row">
        <span className="dlg-label">{t("Pivot")}</span>
        <select className="dlg-input" value={pivot} onChange={(e) => setPivot(e.target.value as Pivot)}>
          <option value="centre">{t("Selection centre")}</option>
          <option value="origin">{t("Origin (0, 0, 0)")}</option>
        </select>
      </label>
      <p className="dlg-help tf-help">{t("Positive angles turn counter-clockwise, seen from the +{axis} side.", { axis: AXES[axis] })}</p>
      <ErrorText id={errorId} error={error} />
    </ToolForm>
  );
}

// Scale ----------------------------------------------------------------------------------------

/** First axis with a size; a flat part cannot be sized along the axis it is flat in. */
function firstSized(size: Vec3): Axis {
  return AXIS_IDS.find((i) => size[i] > 0) ?? 0;
}

interface Problem {
  error: string;
  /** Axes whose field is marked invalid. */
  bad: readonly Axis[];
}

function ScaleForm({ ids, box, summary }: FormProps) {
  const current = boxSize(box);
  const [bySize, setBySize] = useState(false);
  const [keep, setKeep] = useState(true);
  const [percent, setPercent] = useState(() => [100, 100, 100].map(filled));
  const [size, setSize] = useState(() => boxSize(box).map(filled));
  /** The field edited last; with "Keep proportions" it sets the others. */
  const [driver, setDriver] = useState<Axis>(() => firstSized(boxSize(box)));
  const [problem, setProblem] = useState<Problem | null>(null);
  const errorId = useId();
  const first = useRef<HTMLInputElement>(null);
  useInitialFocus(first);

  const check = checkScale({ bySize, keep, percent: percent.map(valueOf), size: size.map(valueOf), driver, current });
  /** Shown live, also when out of range, so the user sees why OK refuses. */
  const factors = check.factors;

  /** The other sizes that keep the box's proportions when axis `i` is set to `value` mm. */
  function proportional(sizes: Field[], i: Axis, value: number): Field[] {
    const next = proportionalSizes(current, i, value);
    return next ? sizes.map((f, j) => (j === i ? f : filled(next[j]))) : sizes;
  }

  function editPercent(i: Axis, text: string) {
    setDriver(i);
    setPercent((p) => (keep ? [typed(text), typed(text), typed(text)] : replaceAt(p, i, typed(text))));
    setProblem(null);
  }

  function editSize(i: Axis, text: string) {
    setDriver(i);
    setSize((s) => {
      const next = replaceAt(s, i, typed(text));
      return keep ? proportional(next, i, parse(text)) : next;
    });
    setProblem(null);
  }

  function switchKeep(next: boolean) {
    setKeep(next);
    setProblem(null);
    if (!next) return;
    // Turning the lock on lines the other fields up with the one edited last.
    if (bySize) setSize((s) => proportional(s, driver, valueOf(s[driver])));
    else setPercent((p) => [p[driver], p[driver], p[driver]]);
  }

  /** Switching between percentage and size carries the current result over when it is valid. */
  function switchBy(next: boolean) {
    if (next === bySize) return;
    const carried = check.error ? null : factors;
    setBySize(next);
    setProblem(null);
    if (next) {
      setSize(current.map((c, i) => filled(c * (carried ? carried[i] : 1))));
      if (!(current[driver] > 0)) setDriver(firstSized(current));
    } else {
      setPercent((carried ?? [1, 1, 1]).map((f) => filled(f * 100)));
    }
  }

  function ok() {
    if (check.error !== null || !factors) {
      setProblem({ error: check.error ?? "", bad: check.bad });
      return;
    }
    // One applied scale also ends Scale mode, as a scale gizmo drag does; a refused one leaves it on.
    if (!applyScale(ids, scaleAbout(factors, centreOf(box)))) {
      setProblem({ error: t("That scale cannot be applied. Try a value closer to 100 %."), bad: [] });
    }
  }

  function reset() {
    setPercent([100, 100, 100].map(filled));
    setSize(current.map(filled));
    setProblem(null);
  }

  const invalid = (i: Axis) => !!problem && problem.bad.includes(i);

  const unit = (text: string) => <span className="dlg-unit">{text}</span>;
  const firstInput = (i: Axis) => (i === firstSized(current) ? first : undefined);

  return (
    <ToolForm
      onApply={ok}
      extra={
        <button type="button" className="dlg-btn" onClick={reset}>
          {t("Reset")}
        </button>
      }
    >
      {summary}
      <Segmented
        label={t("How to scale")}
        value={bySize ? "size" : "percent"}
        options={[
          { value: "percent", label: t("By percentage") },
          { value: "size", label: t("To size") },
        ]}
        onChange={(v) => switchBy(v === "size")}
      />
      <label className="dlg-check">
        <input type="checkbox" checked={keep} onChange={(e) => switchKeep(e.target.checked)} />
        <span className="dlg-check-label">{t("Keep proportions")}</span>
      </label>
      <div className="tf-table">
        <span />
        {AXES.map((a) => (
          <span key={a} className="tf-th">
            {a}
          </span>
        ))}

        <span className="dlg-label">{t("Scale")} {unit("%")}</span>
        {AXIS_IDS.map((i) =>
          bySize ? (
            <span key={i} className="tf-val is-result">
              {factors ? format(factors[i] * 100) : "—"}
            </span>
          ) : (
            <NumberInput
              key={i}
              label={t("Scale {axis} percent", { axis: AXES[i] })}
              value={percent[i].text}
              onChange={(text) => editPercent(i, text)}
              invalid={invalid(i)}
              errorId={errorId}
              inputRef={i === 0 ? first : undefined}
            />
          ),
        )}

        <span className="dlg-label">{t("Size now")} {unit("mm")}</span>
        {AXIS_IDS.map((i) => (
          <span key={i} className="tf-val">
            {format(current[i])}
          </span>
        ))}

        <span className="dlg-label">{t("New size")} {unit("mm")}</span>
        {AXIS_IDS.map((i) =>
          bySize ? (
            <NumberInput
              key={i}
              label={t("New size {axis} mm", { axis: AXES[i] })}
              value={size[i].text}
              onChange={(text) => editSize(i, text)}
              invalid={invalid(i)}
              errorId={errorId}
              disabled={!(current[i] > 0)}
              inputRef={firstInput(i)}
            />
          ) : (
            <span key={i} className={invalid(i) ? "tf-val is-result is-bad" : "tf-val is-result"}>
              {factors ? format(current[i] * factors[i]) : "—"}
            </span>
          ),
        )}
      </div>
      <ErrorText id={errorId} error={problem?.error ?? null} />
    </ToolForm>
  );
}
