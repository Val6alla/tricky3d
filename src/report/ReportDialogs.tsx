// The windows of Generate report and Slice analysis.
import { useEffect, useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Dialog } from "../dialogs/Dialog";
import { CheckRow, NumberRow, within } from "../dialogs/fields";
import "../dialogs/transform.css";
import "../stats/stats.css";
import { formatCount, formatFixed2 } from "../info";
import { browserOnly, errorMessage, withExtension } from "../io/files";
import { pickSaveFile } from "../io/ipc";
import { nextJob } from "../jobs";
import { CANCELLED, cancelRepair } from "../repair/ipc";
import { toCsv } from "../stats/format";
import { exportText } from "../stats/ipc";
import { loadSetting, saveSetting, useStore } from "../store";
import { toast } from "../ui";
import { fetchLayers, largest, layerCells, layersVolume, outline, ticks, type LayerAreas, type LayerReply } from "./layers";
import { pdfHasLetters, runReport } from "./session";
import "./report.css";
import { namesOf, t } from "../texts";

export function ReportDialog({ onClose }: { onClose(): void }) {
  const id = useId();
  const count = useStore((s) => s.selection.length);
  const [title, setTitle] = useState(() => useStore.getState().projectName);
  const [selected, setSelected] = useState(count > 0);
  const [pictures, setPictures] = useState(true);
  function ok() {
    onClose();
    void runReport({ title, selected: selected && count > 0, pictures });
  }
  return (
    <Dialog title={t("Generate report")} onClose={onClose} onOk={ok} okLabel={t("Save…")} className="dlg-arrange">
      <div className="tf-row">
        <label className="dlg-label" htmlFor={id}>
          {t("Title")}
        </label>
        <input id={id} className="dlg-input" type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <CheckRow label={t("Only the selected parts ({n})", { n: formatCount(count) })} checked={selected && count > 0} disabled={count === 0} onChange={setSelected} />
      <CheckRow label={t("With pictures")} help={t("One of all the parts together and a small one of each.")} checked={pictures} onChange={setPictures} />
      <p className="dlg-note">{t("A list of the parts with their size, volume and triangles, as a PDF or a web page (HTML). Pick which in the next window.")}</p>
      {!pdfHasLetters() && <p className="dlg-note">{t("The PDF is written in English, because its font does not have the letters of this language. The web page is in this language.")}</p>}
    </Dialog>
  );
}

type Phase = { kind: "measuring"; job: number; height: number; progress: number } | { kind: "ready"; reply: LayerReply } | { kind: "failed"; message: string };

const HEIGHT_KEY = "tricky3d.layerHeight";

export function LayersDialog({ onClose }: { onClose(): void }) {
  const [text, setText] = useState(() => loadSetting(HEIGHT_KEY) ?? "0.05");
  const height = within(text, 0.001, 10);
  const [phase, setPhase] = useState<Phase>(() => ({ kind: "measuring", job: nextJob(), height: height ?? 0.05, progress: 0 }));
  const job = phase.kind === "measuring" ? phase.job : null;
  const asked = phase.kind === "measuring" ? phase.height : 0;

  useEffect(() => {
    if (job === null) return;
    const s = useStore.getState();
    const chosen = new Set(s.selection);
    const parts = s.parts.filter((p) => chosen.has(p.id)).map(({ name, mesh, matrix }) => ({ name, mesh, matrix }));
    let live = true;
    fetchLayers(parts, asked, job, (progress) => live && setPhase((p) => (p.kind === "measuring" && p.job === job ? { ...p, progress } : p)))
      .then((reply) => live && setPhase({ kind: "ready", reply }))
      .catch((err: unknown) => {
        if (live && err !== CANCELLED) setPhase({ kind: "failed", message: errorMessage(err, t("Could not measure the layers")) });
      });
    return () => {
      live = false;
      cancelRepair(job).catch(() => {});
    };
  }, [job, asked]);

  function measure() {
    if (height === null) return;
    saveSetting(HEIGHT_KEY, text);
    setPhase({ kind: "measuring", job: nextJob(), height, progress: 0 });
  }

  return (
    <Dialog title={t("Slice analysis")} onClose={onClose} className="dlg-layers">
      <form
        className="layers-ask"
        onSubmit={(e) => {
          e.preventDefault();
          measure();
        }}
      >
        <NumberRow label={t("Layer height")} value={text} bad={height === null} onChange={setText} />
        <button type="submit" className="dlg-btn" disabled={height === null || phase.kind === "measuring"}>
          {t("Measure")}
        </button>
      </form>
      {phase.kind === "measuring" && (
        <div className="stats-progress" role="progressbar" aria-label={t("Measuring the layers")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(phase.progress * 100)}>
          <div className="stats-progress-fill" style={{ width: `${phase.progress * 100}%` }} />
        </div>
      )}
      {phase.kind === "failed" && (
        <p className="dlg-error" role="alert">
          {phase.message}
        </p>
      )}
      {phase.kind === "ready" && <LayersResult reply={phase.reply} />}
    </Dialog>
  );
}

/** Layer `i`'s middle, mm. */
const middle = (l: LayerAreas, i: number) => l.from + (i + 0.5) * l.height;

export function LayersResult({ reply }: { reply: LayerReply }) {
  const { layers, leftOut } = reply;
  const most = largest(layers);
  async function save() {
    if (browserOnly(t("Export to CSV"))) return;
    try {
      const path = await pickSaveFile({ title: t("Export the layers"), defaultPath: `${useStore.getState().projectName} layers.csv`, filters: [{ name: "CSV (*.csv)", extensions: ["csv"] }] });
      if (!path) return;
      const target = withExtension(path, "csv");
      await exportText(target, toCsv(layerCells(layers)));
      toast(t("Saved {file}.", { file: target.split(/[\\/]/).pop() ?? "" }));
    } catch (err) {
      toast(errorMessage(err, t("Could not write the CSV file")), "error");
    }
  }
  return (
    <>
      <dl className="layers-facts">
        <div>
          <dt>{t("Layers")}</dt>
          <dd>{formatCount(layers.areas.length)}</dd>
        </div>
        <div>
          <dt>{t("Largest layer")}</dt>
          <dd>{formatFixed2(layers.areas[most] / 100)} cm²</dd>
          <dd className="layers-where">
            {t("layer {number}, {height} mm up", { number: formatCount(most + 1), height: formatFixed2(middle(layers, most)) })}
          </dd>
        </div>
        <div>
          <dt>{t("Volume")}</dt>
          <dd>{formatFixed2(layersVolume(layers) / 1000)} cm³</dd>
        </div>
      </dl>
      <LayerChart layers={layers} />
      {leftOut.length > 0 && <p className="dlg-warn">{t("Not counted: {names}. Repair first.", { names: namesOf(leftOut, 3) })}</p>}
      <div>
        <button type="button" className="dlg-btn" onClick={() => void save()}>
          {t("Export to CSV…")}
        </button>
      </div>
    </>
  );
}

const W = 640;
const H = 250;
const LEFT = 52;
const RIGHT = 14;
const TOP = 22;
const BOTTOM = 36;

/** Area against height: one series, so its title names it. Pointing or the arrow keys read out a layer. */
function LayerChart({ layers }: { layers: LayerAreas }) {
  const [at, setAt] = useState<number | null>(null);
  const n = layers.areas.length;
  const most = largest(layers);
  const rows = ticks(layers.areas[most] / 100, 4);
  const top = rows[rows.length - 1];
  const tall = n * layers.height;
  const wide = W - LEFT - RIGHT;
  const high = H - TOP - BOTTOM;
  const x = (share: number) => LEFT + share * wide;
  const y = (share: number) => TOP + (1 - share) * high;
  const line = outline(layers.areas, top * 100, wide).map(([a, b]) => `${x(a).toFixed(1)},${y(b).toFixed(1)}`);
  const columns = ticks(tall, 6).filter((t) => t <= tall * 1.0001);

  function point(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const share = (((e.clientX - box.left) / box.width) * W - LEFT) / wide;
    setAt(Math.min(n - 1, Math.max(0, Math.floor(share * n))));
  }
  function key(e: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowLeft: -1, PageUp: Math.ceil(n / 20), PageDown: -Math.ceil(n / 20) }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt(Math.min(n - 1, Math.max(0, (at ?? most) + step)));
  }

  const shown = at === null || at >= n ? null : { x: x((at + 0.5) / n), y: y(layers.areas[at] / (top * 100)) };
  return (
    <figure className="layers-chart">
      <figcaption>{t("Area per layer, cm²")}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0} aria-label={t("Area per layer. Largest {area} cm² at {height} mm.", { area: formatFixed2(layers.areas[most] / 100), height: formatFixed2(middle(layers, most)) })} onPointerMove={point} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)} onKeyDown={key}>
        {rows.map((r) => (
          <g key={r}>
            <line className={r === 0 ? "layers-base" : "layers-grid"} x1={LEFT} x2={W - RIGHT} y1={y(r / top)} y2={y(r / top)} />
            <text x={LEFT - 8} y={y(r / top) + 4} textAnchor="end">
              {r.toLocaleString()}
            </text>
          </g>
        ))}
        {columns.map((c) => (
          <text key={c} x={x(c / tall)} y={H - BOTTOM + 16} textAnchor="middle">
            {Number((layers.from + c).toFixed(2)).toLocaleString()}
          </text>
        ))}
        <text x={LEFT + wide / 2} y={H - 4} textAnchor="middle">
          {t("Height, mm")}
        </text>
        <polygon className="layers-area" points={`${x(0)},${y(0)} ${line.join(" ")} ${x(1)},${y(0)}`} />
        <polyline className="layers-line" points={line.join(" ")} />
        {shown && (
          <>
            <line className="layers-cross" x1={shown.x} x2={shown.x} y1={TOP} y2={H - BOTTOM} />
            <circle className="layers-dot" cx={shown.x} cy={shown.y} r={4.5} />
          </>
        )}
      </svg>
      <p className="layers-read" aria-live="polite">
        {at !== null && shown ? t("Layer {number}, {height} mm up: {area} cm²", { number: formatCount(at + 1), height: formatFixed2(middle(layers, at)), area: formatFixed2(layers.areas[at] / 100) }) : t("Point at the chart to read a layer.")}
      </p>
    </figure>
  );
}
