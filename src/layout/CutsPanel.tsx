import { Scissors } from "lucide-react";
import { useClip, type CutScope } from "../clip";
import { runFeature } from "../features";
import "./clip.css";
import { t } from "../texts";

/** Cuts section: which parts to cut (shared with the Plane cut tab) and the Cut button, which opens that tab. */
export function CutsPanel() {
  const scope = useClip((s) => s.cutScope);
  const setCutScope = useClip((s) => s.setCutScope);

  return (
    <div className="cuts">
      <div className="cuts-row">
        <select
          className="clip-select"
          aria-label={t("Parts to cut")}
          value={scope}
          onChange={(e) => setCutScope(e.target.value as CutScope)}
        >
          <option value="selected">{t("Cut selected parts")}</option>
          <option value="all">{t("Cut all parts")}</option>
        </select>
        <button type="button" className="clip-btn clip-btn-primary" onClick={() => runFeature("modify.cut")}>
          <Scissors size={13} aria-hidden="true" />
          {t("Cut")}
        </button>
      </div>
      <p className="rpanel-muted">{t("Cuts along the enabled clip plane, or a plane you set in the Plane cut tab.")}</p>
    </div>
  );
}
