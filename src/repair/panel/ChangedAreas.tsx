// Repair panel, under the tab names and the same in every tab: what the last script or Wrap did to the part's shape
// (the shape check, src-tauri/src/repair/shape.rs), in one or two lines, with "Show changed areas" and the places.
import { TriangleAlert } from "lucide-react";
import { formatCount } from "../../info";
import { viewport } from "../../viewport/api";
import { useRepair } from "../store";
import type { ShapeKind, ShapePlace } from "../types";
import { cx } from "./controls";

/** Per kind: its name in the list, and its colour (repair.css). */
const KINDS: Record<ShapeKind, { label: string; swatch: string }> = {
  lost: { label: "Lost", swatch: "changed-lost" },
  new: { label: "Added", swatch: "changed-new" },
  filled: { label: "Hole closed", swatch: "changed-filled" },
  torn: { label: "Loose end gone", swatch: "changed-lost" },
};

/** "Lost 12.30 mm², 0.31 mm away". */
export function placeText(place: ShapePlace): string {
  return `${KINDS[place.kind].label} ${place.area.toFixed(2)} mm², ${place.distance.toFixed(2)} mm away`;
}

/** Zooms the view to a place, with a margin so a tiny one does not fill it edge to edge. */
export function zoomToPlace(place: ShapePlace): void {
  const [lo, hi] = place.bounds;
  const pad = Math.max(0.5, ...[0, 1, 2].map((k) => (hi[k] - lo[k]) / 4));
  viewport.zoomToBounds({ min: [lo[0] - pad, lo[1] - pad, lo[2] - pad], max: [hi[0] + pad, hi[1] + pad, hi[2] + pad] });
}

const LEGEND = [
  { swatch: "changed-new", text: "Added" },
  { swatch: "changed-filled", text: "Hole closed" },
  { swatch: "changed-lost", text: "Beside what was lost" },
];

export function ChangedAreas() {
  const shape = useRepair((s) => s.session?.shape ?? null);
  const show = useRepair((s) => s.showChanged);
  const setShowChanged = useRepair((s) => s.setShowChanged);
  if (!shape) return null;
  const more = shape.placeCount - shape.places.length;
  return (
    <section className="rp-changed" aria-label="What the last repair changed">
      {shape.summary.map((line, i) => (
        <p key={i} className={cx(i === 0 && shape.alarming ? "rp-warning" : "rp-changed-line")}>
          {i === 0 && shape.alarming && <TriangleAlert size={13} aria-hidden="true" />}
          {line}
        </p>
      ))}
      <label className="clip-check rp-check" title="Colour every place that moved more than 0.05 mm, and list them">
        <input type="checkbox" checked={show} onChange={(e) => setShowChanged(e.target.checked)} />
        Show changed areas
      </label>
      {show && shape.places.length > 0 && (
        <>
          <div className="rp-legend">
            {LEGEND.map(({ swatch, text }) => (
              <span key={swatch}>
                <span className={`rp-swatch rp-swatch-${swatch}`} aria-hidden="true" />
                {text}
              </span>
            ))}
          </div>
          <ul className="rp-places">
            {shape.places.map((place, i) => (
              <li key={i}>
                <button type="button" className="rp-place" title="Zoom to this place" onClick={() => zoomToPlace(place)}>
                  <span className={`rp-swatch rp-swatch-${KINDS[place.kind].swatch}`} aria-hidden="true" />
                  {placeText(place)}
                </button>
              </li>
            ))}
          </ul>
          {more > 0 && <p className="rp-changed-line">{formatCount(more)} smaller places are not listed.</p>}
        </>
      )}
    </section>
  );
}
