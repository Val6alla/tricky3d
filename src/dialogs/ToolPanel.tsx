import { useUi, type PanelTool } from "../ui";
import "../analysis/analysis.css";
import "../modify/modify.css";
import { CutPanel } from "./CutForm";
import "./dialogs.css";
import { TransformPanel } from "./TransformForms";
import "./transform.css";

const TRANSFORM_TABS: { id: PanelTool; label: string }[] = [
  { id: "translate", label: "Move" },
  { id: "rotate", label: "Rotate" },
  { id: "scale", label: "Scale" },
];

/** The right panel's tools that stay open while the parts are worked on: Move, Rotate and Scale, or Plane cut. */
export function ToolPanel({ tool }: { tool: PanelTool }) {
  const setPanelTool = useUi((s) => s.setPanelTool);
  return (
    <section className="an-panel tool-panel" aria-label={tool === "cut" ? "Cut" : "Move, rotate and scale"}>
      <div className="ms-tabs an-tabs md-tabs" role="tablist" aria-label="Tool">
        {tool === "cut" ? (
          <>
            <button type="button" role="tab" className="ms-tab is-selected" aria-selected>
              Plane cut
            </button>
            <button type="button" role="tab" className="ms-tab" aria-selected={false} disabled title="Polygon cut is coming in a future version.">
              Polygon cut <span className="soon-pill">Soon</span>
            </button>
          </>
        ) : (
          TRANSFORM_TABS.map((t) => (
            <button key={t.id} type="button" role="tab" className={`ms-tab${t.id === tool ? " is-selected" : ""}`} aria-selected={t.id === tool} onClick={() => setPanelTool(t.id)}>
              {t.label}
            </button>
          ))
        )}
      </div>
      {tool === "cut" ? <CutPanel /> : <TransformPanel mode={tool} />}
    </section>
  );
}
