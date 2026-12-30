import { useUi, type PanelTool } from "../ui";
import "../analysis/analysis.css";
import "../modify/modify.css";
import { CutPanel } from "./CutForm";
import "./dialogs.css";
import { FreeCutPanel } from "./FreeCutForm";
import { TransformPanel } from "./TransformForms";
import "./transform.css";
import { msg, t } from "../texts";

const TRANSFORM_TABS: { id: PanelTool; label: string }[] = [
  { id: "translate", label: msg("Move") },
  { id: "rotate", label: msg("Rotate") },
  { id: "scale", label: msg("Scale") },
];

const CUT_TABS: { id: PanelTool; label: string }[] = [
  { id: "cut", label: msg("Plane cut") },
  { id: "free-cut", label: msg("Polygon cut") },
];

/** The right panel's tools that stay open while the parts are worked on: Move, Rotate and Scale, or the cuts. */
export function ToolPanel({ tool }: { tool: PanelTool }) {
  const setPanelTool = useUi((s) => s.setPanelTool);
  const cutting = tool === "cut" || tool === "free-cut";
  return (
    <section className="an-panel tool-panel" aria-label={cutting ? t("Cut") : t("Move, rotate and scale")}>
      <div className="ms-tabs an-tabs md-tabs" role="tablist" aria-label={t("Tool")}>
        {(cutting ? CUT_TABS : TRANSFORM_TABS).map((entry) => (
          <button key={entry.id} type="button" role="tab" className={`ms-tab${entry.id === tool ? " is-selected" : ""}`} aria-selected={entry.id === tool} onClick={() => setPanelTool(entry.id)}>
            {t(entry.label)}
          </button>
        ))}
      </div>
      {tool === "cut" ? <CutPanel /> : tool === "free-cut" ? <FreeCutPanel /> : <TransformPanel mode={tool} />}
    </section>
  );
}
