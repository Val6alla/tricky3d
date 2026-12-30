// Repair panel › View: how the working copy is drawn (slim faces) and the Surface selection tool's tolerance.
import { useStore } from "../../store";
import { coloursOf, NO_REPAIR_COLOURS } from "../colours";
import { useRepair } from "../store";
import { SliderField } from "./controls";
import { t } from "../../texts";

/** Slim faces: the smallest angle of a triangle is at most 60° (equilateral), so the slider ends there. */
export const SLIM_ANGLE_MAX = 60;
/** Surface selection crosses edges that bend by up to this many degrees; 180° crosses every edge. */
export const SURFACE_TOLERANCE_MAX = 180;

export function ViewTab() {
  const view = useRepair((s) => s.view);
  const hideSoon = useStore((s) => s.hideSoon);
  const setView = useRepair((s) => s.setView);
  const coloured = useRepair((s) => coloursOf(s.session?.mesh) !== undefined);
  const slim = view.slimColored || view.slimEdges;

  return (
    <div className="rp-body">
      <section className="rp-group" aria-label={t("Part")}>
        <h3 className="rp-title">{t("Part")}</h3>
        <div className="rp-checks">
          <label
            className="clip-check rp-check"
            title={coloured ? t("Draw the part in the colours of its file, one colour per triangle. Highlights stay on top.") : `${t(NO_REPAIR_COLOURS)}.`}
          >
            <input type="checkbox" disabled={!coloured} checked={coloured && view.textures} onChange={(e) => setView({ textures: e.target.checked })} />
            {t("Show textures")}
          </label>
          {!hideSoon && (
            <label className="clip-check rp-check is-soon" title={t("Show transparent part is coming in a future version.")}>
              <input type="checkbox" disabled checked={false} readOnly />
              {t("Show transparent part")}
              <span className="soon-pill">{t("Soon")}</span>
            </label>
          )}
        </div>
        {!coloured && <p className="rpanel-muted">{t(NO_REPAIR_COLOURS)}.</p>}
      </section>
      <section className="rp-group" aria-label={t("Show slim faces")}>
        <h3 className="rp-title">{t("Show slim faces")}</h3>
        <div className="rp-checks">
          <label className="clip-check rp-check" title={t("Draw triangles with a smallest angle below the limit in blue")}>
            <input type="checkbox" checked={view.slimColored} onChange={(e) => setView({ slimColored: e.target.checked })} />
            <span className="rp-swatch rp-swatch-slim" aria-hidden="true" />
            {t("Colored")}
          </label>
          <label className="clip-check rp-check" title={t("Draw the edges of slim triangles")}>
            <input type="checkbox" checked={view.slimEdges} onChange={(e) => setView({ slimEdges: e.target.checked })} />
            <span className="rp-swatch rp-swatch-slim is-line" aria-hidden="true" />
            {t("Highlight edges")}
          </label>
        </div>
        <SliderField
          label={t("Smallest angle")}
          value={view.slimAngle}
          min={0}
          max={SLIM_ANGLE_MAX}
          step={1}
          unit="°"
          disabled={!slim}
          onChange={(slimAngle) => setView({ slimAngle })}
        />
        <p className="rpanel-muted">{t("Slim faces are triangles whose smallest angle is below this.")}</p>
      </section>
      <section className="rp-group" aria-label={t("Surface selection")}>
        <h3 className="rp-title">{t("Surface selection")}</h3>
        <SliderField
          label={t("Tolerance")}
          value={view.surfaceTolerance}
          min={0}
          max={SURFACE_TOLERANCE_MAX}
          step={1}
          unit="°"
          onChange={(surfaceTolerance) => setView({ surfaceTolerance })}
        />
        <p className="rpanel-muted">{t("The Surface tool grows across edges that bend by at most this angle; 180° takes the whole connected surface.")}</p>
      </section>
    </div>
  );
}
