import { useId, useState } from "react";
import { AUTOSAVE_CHOICES, useStore, type AutosaveMinutes, type ImportPlacement } from "../store";
import { IS_MAC } from "../platform";
import type { ScrollAction } from "../viewport/controls";
import "../measure/measure.css";
import { Dialog } from "./Dialog";
import { ShortcutsTab } from "./ShortcutsTab";

const PLACEMENT_OPTIONS: { value: ImportPlacement; label: string }[] = [
  { value: "ask", label: "Ask each time" },
  { value: "always", label: "Always" },
  { value: "never", label: "Never" },
];

const SCROLL_OPTIONS: { value: ScrollAction; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "zoom", label: "Always zooms" },
  { value: "orbit", label: "Always turns the view" },
];

type SettingsTab = "general" | "shortcuts";
const TABS: { id: SettingsTab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "shortcuts", label: "Shortcuts" },
];

export function SettingsDialog({ tab: start = "general", onClose }: { tab?: SettingsTab; onClose(): void }) {
  const [tab, setTab] = useState(start);
  return (
    <Dialog title="Settings" onClose={onClose} className="dlg-settings">
      <div className="ms-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`ms-tab${tab === t.id ? " is-selected" : ""}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "general" ? <GeneralTab /> : <ShortcutsTab />}
    </Dialog>
  );
}

function GeneralTab() {
  const hideSoon = useStore((s) => s.hideSoon);
  const setHideSoon = useStore((s) => s.setHideSoon);
  const importPlacement = useStore((s) => s.importPlacement);
  const setImportPlacement = useStore((s) => s.setImportPlacement);
  const autosave = useStore((s) => s.autosaveMinutes);
  const setAutosave = useStore((s) => s.setAutosaveMinutes);
  const scrollAction = useStore((s) => s.scrollAction);
  const setScrollAction = useStore((s) => s.setScrollAction);
  const scrollHelpId = useId();
  const helpId = useId();
  const placementHelpId = useId();
  const autosaveHelpId = useId();

  return (
    <>
      <section className="dlg-section">
        <h3 className="dlg-section-title">Interface</h3>
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={hideSoon}
            aria-describedby={helpId}
            onChange={(e) => setHideSoon(e.target.checked)}
          />
          <span>
            <span className="dlg-check-label">Hide unavailable features</span>
            <span id={helpId} className="dlg-help">
              Hides buttons marked Soon.
            </span>
          </span>
        </label>
      </section>
      {IS_MAC && (
        <section className="dlg-section">
          <h3 className="dlg-section-title">3D view</h3>
          <label className="dlg-field">
            <span className="dlg-label">Scrolling</span>
            <select
              className="dlg-input dlg-select"
              value={scrollAction}
              aria-describedby={scrollHelpId}
              onChange={(e) => setScrollAction(SCROLL_OPTIONS.find((o) => o.value === e.target.value)?.value ?? "auto")}
            >
              {SCROLL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <span id={scrollHelpId} className="dlg-help">
              Automatic: a mouse wheel zooms, and two fingers on a trackpad turn the view. If your mouse still turns the
              view, choose Always zooms. Pinching always zooms.
            </span>
          </label>
        </section>
      )}
      <section className="dlg-section">
        <h3 className="dlg-section-title">Importing</h3>
        <label className="dlg-field">
          <span className="dlg-label">Place imported parts on the platform</span>
          <select
            className="dlg-input dlg-select"
            value={importPlacement}
            aria-describedby={placementHelpId}
            onChange={(e) => setImportPlacement(PLACEMENT_OPTIONS.find((o) => o.value === e.target.value)?.value ?? "ask")}
          >
            {PLACEMENT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <span id={placementHelpId} className="dlg-help">
            Placing rests each imported file on the platform, centred. File › Import options sets the unit and what a
            file with several objects becomes.
          </span>
        </label>
      </section>
      <section className="dlg-section">
        <h3 className="dlg-section-title">Saving</h3>
        <label className="dlg-field">
          <span className="dlg-label">Save the project automatically</span>
          <select
            className="dlg-input dlg-select"
            value={autosave}
            aria-describedby={autosaveHelpId}
            onChange={(e) => setAutosave(AUTOSAVE_CHOICES.find((m) => m === Number(e.target.value)) ?? 5)}
          >
            {AUTOSAVE_CHOICES.map((m: AutosaveMinutes) => (
              <option key={m} value={m}>
                {m === 0 ? "Off" : `Every ${m} minutes`}
              </option>
            ))}
          </select>
          <span id={autosaveHelpId} className="dlg-help">
            Into tricky3D's own folder, never over your file; the last three are kept. After a crash, tricky3D offers
            the latest one when it starts.
          </span>
        </label>
      </section>
      <p className="dlg-muted">
        <span className="soon-pill">Soon</span>
        More settings are coming in a future version.
      </p>
    </>
  );
}
