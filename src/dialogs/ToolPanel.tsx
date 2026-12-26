import { useUi, type PanelTool } from "../ui";
import "../analysis/analysis.css";
import "../modify/modify.css";
import { CutPanel } from "./CutForm";
import "./dialogs.css";
import { FreeCutPanel } from "./FreeCutForm";
import { TransformPanel } from "./TransformForms";
import "./transform.css";

const TRANSFORM_TABS: { id: PanelTool; label: string }[] = [
  { id: "translate", label: "Move" },
  { id: "rotate", label: "Rotate" },
  { id: "scale", label: "Scale" },
];

const CUT_TABS: { id: PanelTool; label: string }[] = [
  { id: "cut", label: "Plane cut" },
  { id: "free-cut", label: "Polygon cut" },
];

/** The right panel's tools that stay open while the parts are worked on: Move, Rotate and Scale, or the cuts. */
export function ToolPanel({ tool }: { tool: PanelTool }) {
  const setPanelTool = useUi((s) => s.setPanelTool);
  const cutting = tool === "cut" || tool === "free-cut";
  return (
    <section className="an-panel tool-panel" aria-label={cutting ? "Cut" : "Move, rotate and scale"}>
      <div className="ms-tabs an-tabs md-tabs" role="tablist" aria-label="Tool">
        {(cutting ? CUT_TABS : TRANSFORM_TABS).map((t) => (
          <button key={t.id} type="button" role="tab" className={`ms-tab${t.id === tool ? " is-selected" : ""}`} aria-selected={t.id === tool} onClick={() => setPanelTool(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tool === "cut" ? <CutPanel /> : tool === "free-cut" ? <FreeCutPanel /> : <TransformPanel mode={tool} />}
    </section>
  );
}
