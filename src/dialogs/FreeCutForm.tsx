// Modify › Cut › Free cut, the panel's Polygon cut tab: the outline is drawn in the view (src/shape/outline.ts), and the
// parts are cut along it as one looks, straight through or to a depth.
import { useEffect, useState } from "react";
import { useClip } from "../clip";
import { cutTargets } from "../ops/meshOps";
import { clearOutline, closeOutline, drawOutline, isOutlineTool, openOutline, OUTLINE_HINTS, useOutline } from "../shape/outline";
import { runFreeCut } from "../shape/session";
import type { FreeCutSettings, Outline } from "../shape/types";
import { useStore } from "../store";
import { useUi, type OutlineTool } from "../ui";
import { NumberRow, Section, SelectRow, within } from "./fields";
import { useRefusal } from "./refusal";
import { ToolForm } from "./ToolForm";
import { msg, t } from "../texts";

const SHAPES: { tool: OutlineTool; label: string }[] = [
  { tool: "cut-polygon", label: msg("Polygon") },
  { tool: "cut-rectangle", label: msg("Rectangle") },
  { tool: "cut-circle", label: msg("Circle") },
];

export interface FreeCutFields {
  through: boolean;
  depth: string;
  gap: string;
}

/** What the form cuts with, or why it cannot. */
export function checkFreeCut(f: FreeCutFields, outline: Outline | null, targets: number): { settings: FreeCutSettings } | { problem: string; bad?: "depth" | "gap" } {
  const gap = within(f.gap, 0, 20);
  if (gap === null) return { problem: t("Enter a gap from 0 to 20 mm."), bad: "gap" };
  const depth = f.through ? null : within(f.depth, 0.01, 10_000);
  if (!f.through && (depth === null || depth <= gap)) return { problem: t("Enter a depth greater than the gap, up to 10000 mm."), bad: "depth" };
  if (targets === 0) return { problem: t("Select a shown, unlocked part to cut.") };
  if (!outline) return { problem: t("Pick a shape and draw it over the part in the view.") };
  return { settings: { ...outline, depth, gap } };
}

export function FreeCutPanel() {
  const [fields, setFields] = useState<FreeCutFields>({ through: true, depth: "5", gap: "0" });
  const { frame, points, done } = useOutline();
  const viewTool = useUi((s) => s.viewTool);
  const scope = useClip((s) => s.cutScope);
  // Re-renders with the parts; cutTargets reads the store itself.
  const parts = useStore((s) => s.parts);
  const selection = useStore((s) => s.selection);
  const [refused, setRefused] = useRefusal(points, fields, scope, parts, selection);
  const check = checkFreeCut(fields, frame && done ? { ...frame, outline: points } : null, cutTargets(scope).length);
  const edit = (patch: Partial<FreeCutFields>) => setFields((f) => ({ ...f, ...patch }));

  useEffect(() => {
    openOutline();
    return closeOutline;
  }, []);

  async function execute() {
    if (!("settings" in check)) return;
    const { cut, refused } = await runFreeCut(check.settings, scope);
    setRefused(refused);
    if (cut) clearOutline();
  }

  const bad = "bad" in check ? check.bad : undefined;
  return (
    <ToolForm onApply={() => void execute()} applyLabel={t("Cut")} applyDisabled={!("settings" in check)}>
      <Section title={t("Outline")}>
        <div className="fc-shapes" role="group" aria-label={t("Draw")}>
          {SHAPES.map((s) => (
            <button key={s.tool} type="button" className={`clip-btn${viewTool === s.tool ? " clip-btn-primary" : ""}`} aria-pressed={viewTool === s.tool} onClick={() => drawOutline(s.tool)}>
              {t(s.label)}
            </button>
          ))}
          <button type="button" className="clip-btn" disabled={points.length === 0} onClick={clearOutline}>
            {t("Clear")}
          </button>
        </div>
        {isOutlineTool(viewTool) && (
          <p className="dlg-note" role="status">
            {t(OUTLINE_HINTS[viewTool])}
          </p>
        )}
        <p className="dlg-note">{t("The cut goes the way you look, so turn the view first. The view has no perspective while this tab is open.")}</p>
      </Section>
      <SelectRow label={t("Cut", {}, "how deep")} value={fields.through ? "through" : "depth"} options={[["through", t("Straight through")], ["depth", t("To a depth")]]} onChange={(v) => edit({ through: v === "through" })} />
      {!fields.through && <NumberRow label={t("Depth")} value={fields.depth} bad={bad === "depth"} title={t("From the nearest point of the part inside the outline.")} onChange={(depth) => edit({ depth })} />}
      <NumberRow label={t("Gap")} value={fields.gap} bad={bad === "gap"} title={t("How much smaller the piece inside the outline gets, on every side.")} onChange={(gap) => edit({ gap })} />
      <SelectRow label={t("Scope")} value={scope} options={[["selected", t("Cut selected parts")], ["all", t("Cut all parts")]]} onChange={(v) => useClip.getState().setCutScope(v)} />
      {"problem" in check && (
        <p className={bad ? "dlg-error" : "dlg-note"} role={bad ? "alert" : "status"}>
          {check.problem}
        </p>
      )}
      {refused && (
        <p className="dlg-error" role="alert">
          {refused}
        </p>
      )}
    </ToolForm>
  );
}
