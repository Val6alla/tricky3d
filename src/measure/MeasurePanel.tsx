// Measure mode's right panel: the Measurements list (every measurement with its value; a click highlights it, the
// cross deletes it), the Tools tab (a button per group of tools with the tools in a dropdown, what the one picked
// measures between and what to click), and the Options (snapping, the axes of a distance, radius or diameter, marker
// and arrow sizes). Advanced, Reset and Cancel at the bottom.
import { useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import { anyEnabled, useClip } from "../clip";
import { Menu } from "../menus/Menu";
import { submenuEntries } from "../menus/entries";
import { useStore } from "../store";
import { toast } from "../ui";
import { detailLines, valueText } from "./format";
import { CHOSEN_ICONS, GROUP_ICONS } from "./icons";
import { allMeasurements, closeMeasure, deleteMeasurement, pickMeasureGroup, resetMeasurements, selectMeasurement, setPanelTab } from "./session";
import { useMeasure, type MeasurePanelTab } from "./store";
import { GROUP_LABELS, TOOLS, chosenItems, chosenOp, chosenText, describe, nextClickText, toolById, toolForGroup, type MeasureTool, type ToolGroup } from "./tools";
import type { SnapMode } from "./types";
import "./measure.css";
import { msg, t } from "../texts";

const TABS: { id: MeasurePanelTab; label: string }[] = [
  { id: "measurements", label: msg("Measurements") },
  { id: "tools", label: msg("Tools") },
  { id: "options", label: msg("Options") },
];

export function MeasurePanel() {
  const tab = useMeasure((s) => s.session?.panelTab ?? "measurements");
  return (
    <section className="ms-panel" aria-label={t("Measure")}>
      <div className="ms-tabs" role="tablist">
        {TABS.map((entry) => (
          <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} className={`ms-tab${tab === entry.id ? " is-selected" : ""}`} onClick={() => setPanelTab(entry.id)}>
            {t(entry.label)}
          </button>
        ))}
      </div>
      <div className="ms-body">{tab === "measurements" ? <MeasurementsTab /> : tab === "tools" ? <ToolsTab /> : <OptionsTab />}</div>
      <div className="ms-actions">
        <button type="button" className="dlg-btn" title={t("Advanced measurement options are coming in a future version.")} onClick={() => toast(t("Advanced measurement options are coming in a future version."))}>
          {t("Advanced")} <span className="soon-pill">{t("Soon")}</span>
        </button>
        <button type="button" className="dlg-btn" title={t("Delete every measurement (one undo step).")} onClick={resetMeasurements}>
          {t("Reset")}
        </button>
        <button type="button" className="dlg-btn" onClick={closeMeasure}>
          {t("Cancel")}
        </button>
      </div>
    </section>
  );
}

function MeasurementsTab() {
  const parts = useStore((s) => s.parts);
  const results = useMeasure((s) => s.results);
  const selected = useMeasure((s) => s.session?.selected ?? null);
  const session = useMeasure((s) => s.session);
  const list = useMemo(() => allMeasurements(parts), [parts]);
  const tool = toolById(session?.tool ?? "");

  return (
    <>
      {tool && session && (
        <p className="ms-next" role="status">
          {t(tool.label)}: {nextClickText(tool, session.picks.length, session.points.length)}
        </p>
      )}
      {list.length === 0 ? (
        <p className="rpanel-muted">{t("No measurements yet. Pick a tool in the Measurement tab and click on a part.")}</p>
      ) : (
        <ul className="ms-list" aria-label={t("Measurements")}>
          {list.map(({ part, measurement }, i) => {
            const entry = results[measurement.id];
            const label = toolById(measurement.tool)?.label ?? measurement.tool;
            return (
              <li key={measurement.id} className={`ms-item${selected === measurement.id ? " is-selected" : ""}`}>
                <button type="button" className="ms-item-main" aria-pressed={selected === measurement.id} onClick={() => selectMeasurement(selected === measurement.id ? null : measurement.id)}>
                  <span className="ms-item-title">
                    {i + 1}. {t(label)}
                  </span>
                  <span className="ms-item-part">{part.name}</span>
                  <span className="ms-item-value">{entry?.result ? valueText(measurement, entry.result) : (entry?.error ?? "…")}</span>
                  {selected === measurement.id && entry?.result && detailLines(entry.result).map((line) => <span key={line} className="ms-item-detail">{line}</span>)}
                </button>
                <button type="button" className="ms-delete" aria-label={t("Delete measurement {number}", { number: i + 1 })} title={t("Delete this measurement.")} onClick={() => deleteMeasurement(measurement.id)}>
                  <X size={13} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** The Tools tab's row of group buttons, in the Measurement tab's order. */
export const GROUP_ORDER: ToolGroup[] = ["point", "edge", "circle", "circle3", "sphere4", "surface", "wall", "angle3"];

/** Groups of more than one tool have an arrow beside their button that lists them; Wall thickness and 3-point angle don't. */
const hasDropdown = (group: ToolGroup) => TOOLS.filter((t) => t.group === group).length > 1;

function ToolsTab() {
  const tool = toolById(useMeasure((s) => s.session?.tool ?? ""));
  const lastTools = useMeasure((s) => s.lastTools);
  return <ToolsView tool={tool} lastTools={lastTools} />;
}

/**
 * The Tools tab for the tool picked: Tool selection (one button per group, with the group's own icon, picking the tool
 * `lastTools` says, and the group's tools in a dropdown), then Chosen tools (what the tool works out and the things it
 * measures between, side by side) and Description (a line per thing to pick, then what is measured).
 */
export function ToolsView({ tool, lastTools }: { tool: MeasureTool | undefined; lastTools: Partial<Record<ToolGroup, string>> }) {
  return (
    <>
      <Box title={t("Tool selection")}>
        <div className="ms-groups" role="toolbar" aria-label={t("Measurement tools")}>
          {GROUP_ORDER.map((group) => (
            <GroupButton key={group} group={group} active={tool?.group === group} last={lastTools[group]} />
          ))}
        </div>
      </Box>
      <Box title={t("Chosen tools")}>
        {tool && (
          <p className="ms-chosen" aria-label={chosenText(tool)}>
            <span className="ms-chosen-op">{t(chosenOp(tool))}:</span>
            <span className="ms-chosen-items">
              {chosenItems(tool).map((item, i) => {
                const Icon = CHOSEN_ICONS[item.icon];
                return (
                  <span key={i} className="ms-chosen-item">
                    <Icon size={16} strokeWidth={1.75} aria-hidden />
                    {t(item.label)}
                  </span>
                );
              })}
            </span>
          </p>
        )}
      </Box>
      <Box title={t("Description")} grow>
        {tool && (
          <div className="ms-text">
            {describe(tool).map((line, i) => (
              <p key={i}>{t(line)}</p>
            ))}
          </div>
        )}
      </Box>
    </>
  );
}

function GroupButton({ group, active, last }: { group: ToolGroup; active: boolean; last: string | undefined }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const dropdown = hasDropdown(group);
  const tool = toolForGroup(group, { [group]: last });
  const Icon = GROUP_ICONS[group];
  const name = dropdown ? `${t(GROUP_LABELS[group])}: ${t(tool.label)}` : t(GROUP_LABELS[group]);
  const listName = t("{group} tools", { group: t(GROUP_LABELS[group]) });
  return (
    <div ref={wrap} className={`ms-group${active ? " is-active" : ""}${menuAt ? " is-open" : ""}`} tabIndex={-1}>
      <button
        type="button"
        className="ms-group-main"
        aria-label={name}
        aria-pressed={active}
        title={name}
        onClick={() => {
          setMenuAt(null);
          pickMeasureGroup(group);
        }}
      >
        <Icon size={18} strokeWidth={1.75} aria-hidden />
      </button>
      {dropdown && (
        <button
          type="button"
          className="ms-group-arrow"
          aria-label={listName}
          aria-haspopup="menu"
          aria-expanded={menuAt !== null}
          title={listName}
          onClick={() => setMenuAt(menuAt ? null : wrap.current)}
        >
          <ChevronDown size={10} strokeWidth={2.25} aria-hidden />
        </button>
      )}
      {menuAt && <Menu entries={submenuEntries(`measure.${group}`)} anchor={{ el: menuAt }} label={listName} onClose={() => setMenuAt(null)} />}
    </div>
  );
}

/** A titled box, as the Tools tab's three sections. */
function Box({ title, grow, children }: { title: string; grow?: boolean; children: ReactNode }) {
  return (
    <fieldset className={`ms-box${grow ? " ms-box-grow" : ""}`}>
      <legend className="ms-heading">{title}</legend>
      {children}
    </fieldset>
  );
}

const SNAPS: { id: SnapMode; label: string; hint: string; clip?: boolean }[] = [
  { id: "auto", label: msg("Automatic"), hint: msg("A corner when one is near the pointer, else a real edge when one is near, else the point clicked.") },
  { id: "free", label: msg("Free point"), hint: msg("The point clicked on the surface, not snapped.") },
  { id: "edge", label: msg("Point on edge"), hint: msg("The nearest point on the nearest real edge, where the surface folds.") },
  { id: "node", label: msg("Point on node"), hint: msg("The nearest corner of the mesh.") },
  { id: "clip-line", label: msg("Point on clip line"), hint: msg("Where a clip plane cuts the surface. Needs a clip plane."), clip: true },
  { id: "clip-corner", label: msg("Point on clip line corner"), hint: msg("Where a clip plane crosses a real edge. Needs a clip plane."), clip: true },
];

function OptionsTab() {
  const options = useMeasure((s) => s.options);
  const set = useMeasure((s) => s.setOptions);
  const clipping = useClip((c) => anyEnabled(c));
  return (
    <>
      <Fieldset title={t("Snapping")}>
        {SNAPS.map((s) => (
          <label key={s.id} className="dlg-check" title={t(s.hint)}>
            <input type="radio" name="ms-snap" checked={options.snap === s.id} disabled={s.clip && !clipping} onChange={() => set({ snap: s.id })} />
            <span className="dlg-check-label">{t(s.label)}</span>
          </label>
        ))}
      </Fieldset>
      <Fieldset title={t("Distance measurement options")}>
        <div className="ms-row">
          {(["X", "Y", "Z"] as const).map((axis, k) => (
            <label key={axis} className="dlg-check" title={t("Show the distance along {axis} on the next measurement's label.", { axis })}>
              <input
                type="checkbox"
                checked={options.axes[k]}
                onChange={(e) => set({ axes: options.axes.map((v, j) => (j === k ? e.target.checked : v)) as [boolean, boolean, boolean] })}
              />
              <span className="dlg-check-label">{axis}</span>
            </label>
          ))}
        </div>
      </Fieldset>
      <Fieldset title={t("Radius measurement options")}>
        <div className="ms-row">
          <label className="dlg-check">
            <input type="radio" name="ms-radius" checked={!options.diameter} onChange={() => set({ diameter: false })} />
            <span className="dlg-check-label">{t("Radius")}</span>
          </label>
          <label className="dlg-check">
            <input type="radio" name="ms-radius" checked={options.diameter} onChange={() => set({ diameter: true })} />
            <span className="dlg-check-label">{t("Diameter")}</span>
          </label>
        </div>
      </Fieldset>
      <Fieldset title={t("Display options")}>
        <Percent label={t("Marker size")} value={options.markerSize} onChange={(markerSize) => set({ markerSize })} />
        <label className="dlg-check">
          <input type="checkbox" checked={options.scaleArrows} onChange={(e) => set({ scaleArrows: e.target.checked })} />
          <span className="dlg-check-label">{t("Scale arrows when zooming")}</span>
        </label>
        <Percent label={t("Arrow size")} value={options.arrowSize} onChange={(arrowSize) => set({ arrowSize })} />
      </Fieldset>
    </>
  );
}

function Fieldset({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="ms-fieldset">
      <legend className="ms-heading">{title}</legend>
      {children}
    </fieldset>
  );
}

function Percent({ label, value, onChange }: { label: string; value: number; onChange(v: number): void }) {
  return (
    <label className="ms-percent">
      <span>{label}</span>
      <input type="range" min={25} max={300} step={5} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="ms-percent-value">{value}%</span>
    </label>
  );
}
