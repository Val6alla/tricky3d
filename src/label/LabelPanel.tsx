// Label generation › the right panel for the selected label, top to bottom: what the label shows (Caption and Font;
// the picture and Threshold; the list), then Height, Width with Keep aspect ratio, Depth with a slider, Build type (a
// tag's Thickness and Variant), and Apply and Cancel at the bottom. Every change goes through src/label/session.ts.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ImagePlus } from "lucide-react";
import { Dialog } from "../dialogs/Dialog";
import { parseNumber } from "../numbers";
import { FontDialog } from "./FontDialog";
import { useLabel } from "./store";
import {
  answer,
  applyLabelMode,
  cancelApply,
  closeLabelMode,
  labelWidth,
  pickLabelCsv,
  pickLabelPicture,
  shapeKey,
  updateLabel,
} from "./session";
import { BUILD_TYPES, DEFAULT_NUMBERS, KIND_LABELS, listEntries, type BuildType, type ListSource, type PlacedLabel } from "./types";
import "../repair/repair.css";
import "./label.css";
import { msg, t, tn } from "../texts";

/** Typing must not reach the app shortcuts. */
function keys(e: React.KeyboardEvent) {
  e.stopPropagation();
}

const DEPTH_MAX = 10;

/** A number field that keeps what is typed until it parses, then sets `onValue` (more than `min`). */
function NumberField({
  value,
  onValue,
  min = 0,
  disabled = false,
  label,
  integer = false,
}: {
  value: number;
  onValue(v: number): void;
  min?: number;
  disabled?: boolean;
  label: string;
  integer?: boolean;
}) {
  const shown = integer ? String(Math.round(value)) : String(Math.round(value * 100) / 100);
  const [text, setText] = useState(shown);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(shown);
  }, [shown]);
  const parsed = parseNumber(text);
  const wrong = parsed === null || parsed <= min || (integer && !Number.isInteger(parsed));
  return (
    <input
      className="dlg-input lbl-number"
      type="text"
      inputMode={integer ? "numeric" : "decimal"}
      aria-label={label}
      aria-invalid={wrong ? true : undefined}
      disabled={disabled}
      value={disabled ? shown : text}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        setText(shown);
      }}
      onChange={(e) => {
        setText(e.target.value);
        const v = parseNumber(e.target.value);
        if (v !== null && v > min && (!integer || Number.isInteger(v))) onValue(v);
      }}
      onKeyDown={keys}
    />
  );
}

/** A thumbnail of the picture with the parts darker than the threshold shown solid: what will be raised or sunk. */
function PicturePreview({ label }: { label: PlacedLabel }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const picture = label.picture;
  useEffect(() => {
    const c = canvas.current;
    if (!c || !picture) return;
    c.width = picture.width;
    c.height = picture.height;
    const context = c.getContext("2d");
    if (!context) return;
    const image = context.createImageData(picture.width, picture.height);
    for (let i = 0; i < picture.gray.length; i++) {
      const dark = picture.gray[i] < label.threshold;
      const g = dark ? 40 : 235;
      image.data.set([g, g, g, 255], i * 4);
    }
    context.putImageData(image, 0, 0);
  }, [picture, label.threshold]);
  return (
    <button type="button" className="lbl-picture" onClick={() => void pickLabelPicture(label.id)} title={t("Pick a PNG, JPEG or BMP picture.")}>
      {picture ? (
        <canvas ref={canvas} className="lbl-picture-canvas" aria-label={picture.name} />
      ) : (
        <span className="lbl-picture-empty">
          <ImagePlus size={28} aria-hidden="true" />
          {t("Click to add image")}
        </span>
      )}
    </button>
  );
}

function ListFields({ label }: { label: PlacedLabel }) {
  const source = label.list;
  const set = (list: ListSource, step = msg("Change list")) => updateLabel(label.id, { list }, step);
  const entries = useMemo(() => listEntries(source), [source]);
  const names = { start: t("Start", {}, "first number"), step: t("Step"), count: t("Count"), digits: t("Digits") };
  const example = entries.slice(0, 3).join(", ") + (entries.length > 3 ? ", …" : "");
  const columns = source.kind === "csv" ? Math.max(0, ...source.rows.map((r) => r.length)) : 0;
  return (
    <>
      <div className="lbl-row">
        <span className="lbl-label">{t("List")}</span>
        <div className="lbl-segmented" role="radiogroup" aria-label={t("List")}>
          <label>
            <input type="radio" checked={source.kind === "numbers"} onChange={() => set(DEFAULT_NUMBERS, t("Running numbers"))} />
            {t("Running numbers")}
          </label>
          <label>
            <input type="radio" checked={source.kind === "csv"} onChange={() => void pickLabelCsv(label.id)} />
            {t("CSV file")}
          </label>
        </div>
      </div>
      {source.kind === "numbers" ? (
        <div className="lbl-grid">
          {(["start", "step", "count", "digits"] as const).map((key) => (
            <label key={key} className="lbl-cell">
              <span className="lbl-label">{names[key]}</span>
              <NumberField
                label={names[key]}
                integer
                min={key === "count" ? 0 : key === "digits" ? -1 : -1e9}
                value={source[key]}
                onValue={(v) => set({ ...source, [key]: Math.min(v, key === "count" ? 500 : key === "digits" ? 12 : v) })}
              />
            </label>
          ))}
          {(["prefix", "suffix"] as const).map((key) => (
            <label key={key} className="lbl-cell">
              <span className="lbl-label">{key === "prefix" ? t("Prefix") : t("Suffix")}</span>
              <input className="dlg-input" type="text" value={source[key]} onChange={(e) => set({ ...source, [key]: e.target.value })} onKeyDown={keys} />
            </label>
          ))}
        </div>
      ) : (
        <div className="lbl-grid">
          <span className="lbl-file" title={source.file}>
            {source.file}
          </span>
          <button type="button" className="dlg-btn" onClick={() => void pickLabelCsv(label.id)}>
            {t("Load CSV file…")}
          </button>
          <label className="lbl-cell">
            <span className="lbl-label">{t("Column")}</span>
            <select className="dlg-input" value={source.column} onChange={(e) => set({ ...source, column: Number(e.target.value) })} onKeyDown={keys}>
              {[...Array(columns).keys()].map((c) => (
                <option key={c} value={c}>
                  {source.header ? (source.rows[0]?.[c] ?? t("Column {number}", { number: c + 1 })) : t("Column {number}", { number: c + 1 })}
                </option>
              ))}
            </select>
          </label>
          <label className="lbl-check">
            <input type="checkbox" checked={source.header} onChange={(e) => set({ ...source, header: e.target.checked })} />
            {t("First row is a header")}
          </label>
        </div>
      )}
      <p className="lbl-note" role="status">
        {entries.length === 0 ? t("The list is empty.") : tn("{n} copy: {example}", "{n} copies: {example}", entries.length, { example })}
      </p>
    </>
  );
}

function Form({ label }: { label: PlacedLabel }) {
  const captionId = useId();
  const [fontOpen, setFontOpen] = useState(false);
  // Subscribed, so the width follows the shape once Rust has drawn it.
  const entry = useLabel((s) => s.shapes[shapeKey(label)]);
  const width = labelWidth(label);
  const set = (patch: Partial<PlacedLabel>, step: string) => updateLabel(label.id, patch, step);
  const usesFont = label.kind !== "image";
  return (
    <div className="lbl-form">
      <h3 className="lib-subheading">{t(KIND_LABELS[label.kind])}</h3>
      {(label.kind === "text" || label.kind === "tag") && (
        <label className="lbl-row lbl-row-top" htmlFor={captionId}>
          <span className="lbl-label">{t("Caption")}</span>
          <textarea
            id={captionId}
            className="dlg-input lbl-caption"
            value={label.caption}
            spellCheck={false}
            onChange={(e) => set({ caption: e.target.value }, t("Change caption"))}
            onKeyDown={keys}
          />
        </label>
      )}
      {label.kind === "image" && (
        <>
          <div className="lbl-row lbl-row-top">
            <span className="lbl-label">{t("Image")}</span>
            <PicturePreview label={label} />
          </div>
          <div className="lbl-row">
            <span className="lbl-label">{t("Threshold")}</span>
            <input
              type="range"
              min={0.02}
              max={0.98}
              step={0.01}
              value={label.threshold}
              aria-label={t("Threshold")}
              title={t("Parts of the picture darker than this are raised or sunk.")}
              onChange={(e) => set({ threshold: Number(e.target.value) }, t("Change threshold"))}
            />
          </div>
        </>
      )}
      {label.kind === "list" && <ListFields label={label} />}
      {usesFont && (
        <div className="lbl-row">
          <span className="lbl-label">{t("Font")}</span>
          <div className="lbl-font">
            <button type="button" className="dlg-btn lbl-font-name" onClick={() => setFontOpen(true)} title={t("Pick the font, its style and size.")}>
              {t(label.font.family)}
              {label.font.style && label.font.style !== "Regular" ? ` ${label.font.style}` : ""}
            </button>
            <button type="button" className="dlg-btn" aria-label={t("Font, style and size")} onClick={() => setFontOpen(true)}>
              …
            </button>
          </div>
        </div>
      )}
      {entry?.status === "error" && (
        <p className="lbl-problem" role="alert">
          {entry.message}
        </p>
      )}
      <div className="lbl-row">
        <span className="lbl-label">{t("Height")}</span>
        <span className="lbl-with-unit">
          <NumberField label={t("Height")} value={label.height} onValue={(height) => set({ height }, t("Change height"))} />
          <span className="dlg-unit">mm</span>
        </span>
      </div>
      <div className="lbl-row">
        <span className={`lbl-label${label.keepAspect ? " is-disabled" : ""}`}>{t("Width")}</span>
        <span className="lbl-with-unit">
          <NumberField label={t("Width")} value={width ?? label.width} disabled={label.keepAspect} onValue={(w) => set({ width: w }, t("Change width"))} />
          <span className="dlg-unit">mm</span>
          <label className="lbl-check">
            <input type="checkbox" checked={label.keepAspect} onChange={(e) => set({ keepAspect: e.target.checked }, t("Keep aspect ratio"))} />
            {t("Keep aspect ratio")}
          </label>
        </span>
      </div>
      <div className="lbl-row">
        <span className="lbl-label">{t("Depth")}</span>
        <span className="lbl-with-unit">
          <NumberField label={t("Depth")} value={label.depth} onValue={(depth) => set({ depth }, t("Change depth"))} />
          <span className="dlg-unit">mm</span>
          <input
            type="range"
            className="lbl-slider"
            min={0.1}
            max={DEPTH_MAX}
            step={0.1}
            value={Math.min(label.depth, DEPTH_MAX)}
            aria-label={t("Depth slider")}
            onChange={(e) => set({ depth: Number(e.target.value) }, t("Change depth"))}
          />
        </span>
      </div>
      {label.kind === "tag" && (
        <div className="lbl-row">
          <span className="lbl-label">{t("Thickness")}</span>
          <span className="lbl-with-unit">
            <NumberField label={t("Thickness")} value={label.thickness} onValue={(thickness) => set({ thickness }, t("Change thickness"))} />
            <span className="dlg-unit">mm</span>
          </span>
        </div>
      )}
      <div className="lbl-row">
        <span className="lbl-label">{label.kind === "tag" ? t("Variant") : t("Build type")}</span>
        <select className="dlg-input" value={label.build} onChange={(e) => set({ build: e.target.value as BuildType }, t("Change build type"))} onKeyDown={keys}>
          {BUILD_TYPES.map((b) => (
            <option key={b.value} value={b.value}>
              {t(b.label)}
            </option>
          ))}
        </select>
      </div>
      {fontOpen && (
        <FontDialog
          font={label.font}
          size={label.fontSize}
          onClose={() => setFontOpen(false)}
          onPick={(font, fontSize) => {
            set({ font, fontSize }, t("Change font"));
            setFontOpen(false);
          }}
        />
      )}
    </div>
  );
}

/** Apply's "remove the original?" and Close's "leave without applying?", with Yes and No. */
function Question() {
  const question = useLabel((s) => s.question);
  if (!question) return null;
  return (
    <Dialog title={question.title} onOk={() => answer(true)} okLabel={t("Yes")} onClose={() => answer(false)} closeLabel={t("No")} className="lbl-question">
      <p className="lbl-question-text">{question.text}</p>
    </Dialog>
  );
}

export function LabelPanel() {
  const session = useLabel((s) => s.session);
  const busy = useLabel((s) => s.busy);
  if (!session) return null;
  const label = session.labels.find((l) => l.id === session.selected) ?? null;
  return (
    <section className="lib-panel lbl-panel" aria-label={t("Label options")}>
      {label ? (
        <Form key={label.id} label={label} />
      ) : (
        <p className="lbl-empty">
          {session.labels.length === 0
            ? t("Click on the part where the label goes.")
            : t("Click a label in the view or under the part in the parts list to change it, or Place label to add another.")}
        </p>
      )}
      <Question />
      <div className="lib-actions">
        {busy ? (
          <>
            <span className="lib-busy" role="status">
              <span className="statusbar-spinner" aria-hidden="true" />
              {busy.cancelling ? t("Cancelling…") : t("Adding the labels… {percent}%", { percent: Math.round(busy.fraction * 100) })}
            </span>
            <button type="button" className="dlg-btn" onClick={cancelApply} disabled={busy.cancelling}>
              {t("Cancel")}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="dlg-btn dlg-btn-primary lbl-action" onClick={() => void applyLabelMode()}>
              {t("Apply")}
            </button>
            <button type="button" className="dlg-btn lbl-action" onClick={() => void closeLabelMode()}>
              {t("Cancel")}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
