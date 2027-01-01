import { useId, useState } from "react";
import { AUTOSAVE_CHOICES, useStore, type AutosaveMinutes, type ImportPlacement } from "../store";
import { IS_MAC } from "../platform";
import type { ScrollAction } from "../viewport/controls";
import "../measure/measure.css";
import { Dialog } from "./Dialog";
import { ShortcutsTab } from "./ShortcutsTab";
import { LANGUAGES, language, languageTag, msg, setLanguage, t, type Language } from "../texts";

const PLACEMENT_OPTIONS: { value: ImportPlacement; label: string }[] = [
  { value: "ask", label: msg("Ask each time") },
  { value: "always", label: msg("Always") },
  { value: "never", label: msg("Never") },
];

const SCROLL_OPTIONS: { value: ScrollAction; label: string }[] = [
  { value: "auto", label: msg("Automatic") },
  { value: "zoom", label: msg("Always zooms") },
  { value: "orbit", label: msg("Always turns the view") },
];

type SettingsTab = "general" | "shortcuts";
const TABS: { id: SettingsTab; label: string }[] = [
  { id: "general", label: msg("General") },
  { id: "shortcuts", label: msg("Shortcuts") },
];

export function SettingsDialog({ tab: start = "general", onClose }: { tab?: SettingsTab; onClose(): void }) {
  const [tab, setTab] = useState(start);
  return (
    <Dialog title={t("Settings")} onClose={onClose} className="dlg-settings">
      <div className="ms-tabs" role="tablist">
        {TABS.map((entry) => (
          <button key={entry.id} type="button" role="tab" aria-selected={tab === entry.id} className={`ms-tab${tab === entry.id ? " is-selected" : ""}`} onClick={() => setTab(entry.id)}>
            {t(entry.label)}
          </button>
        ))}
      </div>
      {tab === "general" ? <GeneralTab /> : <ShortcutsTab />}
    </Dialog>
  );
}

/** "Jezik (Language)": also in English, for whoever picked a language they cannot read. */
const languageLabel = () => (t("Language") === "Language" ? "Language" : `${t("Language")} (Language)`);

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
  const languageHelpId = useId();
  const placementHelpId = useId();
  const autosaveHelpId = useId();

  return (
    <>
      <section className="dlg-section">
        <h3 className="dlg-section-title">{t("Interface")}</h3>
        <label className="dlg-field">
          <span className="dlg-label">{languageLabel()}</span>
          <select className="dlg-input dlg-select" value={language()} aria-describedby={languageHelpId} onChange={(e) => void setLanguage(e.target.value as Language)}>
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id} lang={languageTag(l.id)}>
                {l.name}
              </option>
            ))}
          </select>
          <span id={languageHelpId} className="dlg-help">
            {t("The translations were made by a machine and may have wrong words. Each language is one file, src/locales/<language>.json in tricky3D's source: open it, change the line and send a pull request. The help pages are in English.")}
          </span>
        </label>
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={hideSoon}
            aria-describedby={helpId}
            onChange={(e) => setHideSoon(e.target.checked)}
          />
          <span>
            <span className="dlg-check-label">{t("Hide unavailable features")}</span>
            <span id={helpId} className="dlg-help">
              {t("Hides buttons marked Soon.")}
            </span>
          </span>
        </label>
      </section>
      {IS_MAC && (
        <section className="dlg-section">
          <h3 className="dlg-section-title">{t("3D view")}</h3>
          <label className="dlg-field">
            <span className="dlg-label">{t("Scrolling")}</span>
            <select
              className="dlg-input dlg-select"
              value={scrollAction}
              aria-describedby={scrollHelpId}
              onChange={(e) => setScrollAction(SCROLL_OPTIONS.find((o) => o.value === e.target.value)?.value ?? "auto")}
            >
              {SCROLL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(o.label)}
                </option>
              ))}
            </select>
            <span id={scrollHelpId} className="dlg-help">
              {t("Automatic: a mouse wheel zooms, and two fingers on a trackpad turn the view. If your mouse still turns the view, choose Always zooms. Pinching always zooms.")}
            </span>
          </label>
        </section>
      )}
      <section className="dlg-section">
        <h3 className="dlg-section-title">{t("Importing")}</h3>
        <label className="dlg-field">
          <span className="dlg-label">{t("Place imported parts on the platform")}</span>
          <select
            className="dlg-input dlg-select"
            value={importPlacement}
            aria-describedby={placementHelpId}
            onChange={(e) => setImportPlacement(PLACEMENT_OPTIONS.find((o) => o.value === e.target.value)?.value ?? "ask")}
          >
            {PLACEMENT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {t(o.label)}
              </option>
            ))}
          </select>
          <span id={placementHelpId} className="dlg-help">
            {t("Placing rests each imported file on the platform, centred. File › Import options sets the unit and what a file with several objects becomes.")}
          </span>
        </label>
      </section>
      <section className="dlg-section">
        <h3 className="dlg-section-title">{t("Saving")}</h3>
        <label className="dlg-field">
          <span className="dlg-label">{t("Save the project automatically")}</span>
          <select
            className="dlg-input dlg-select"
            value={autosave}
            aria-describedby={autosaveHelpId}
            onChange={(e) => setAutosave(AUTOSAVE_CHOICES.find((m) => m === Number(e.target.value)) ?? 5)}
          >
            {AUTOSAVE_CHOICES.map((m: AutosaveMinutes) => (
              <option key={m} value={m}>
                {m === 0 ? t("Off") : t("Every {n} minutes", { n: m })}
              </option>
            ))}
          </select>
          <span id={autosaveHelpId} className="dlg-help">
            {t("Into tricky3D's own folder, never over your file; the last three are kept. After a crash, tricky3D offers the latest one when it starts.")}
          </span>
        </label>
      </section>
      <p className="dlg-muted">
        <span className="soon-pill">{t("Soon")}</span>
        {t("More settings are coming in a future version.")}
      </p>
    </>
  );
}
