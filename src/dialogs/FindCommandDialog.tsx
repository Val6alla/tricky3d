import { useMemo, useState, type KeyboardEvent } from "react";
import { activate, effectiveStatus, labelOf, missingFor, shortcutOf, type Feature } from "../features";
import { findCommands, shownPath } from "../menus/places";
import { useStore } from "../store";
import { toast } from "../ui";
import { Dialog } from "./Dialog";
import "./findCommand.css";
import { t } from "../texts";

/** Closes the window and runs the command, or says what it still needs and leaves the window open. */
export function runFound(f: Feature, onClose: () => void): void {
  const missing = t(missingFor(f) ?? "");
  if (missing) {
    toast(`${labelOf(f)}: ${missing.charAt(0).toLowerCase()}${missing.slice(1).replace(/\.$/, "")}.`);
    return;
  }
  // Closed first: the command may open a dialog of its own.
  onClose();
  activate(f);
}

/**
 * Help › Find a command: type a few letters, see each match with where it lives, and run it. One that needs a
 * selected part or an open mode first is greyed out with the reason beside it, and running it anyway keeps the window.
 */
export function FindCommandDialog({ onClose, start = "" }: { onClose(): void; start?: string }) {
  const hideSoon = useStore((s) => s.hideSoon);
  const [query, setQuery] = useState(start);
  const [at, setAt] = useState(0);
  // Opened over whatever was selected; missingFor counts it.
  const selected = useStore((s) => s.selection.length);
  const found = useMemo(() => findCommands(query, hideSoon), [query, hideSoon]);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const next = Math.min(found.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
    setAt(next);
    document.getElementById(`find-command-${next}`)?.scrollIntoView({ block: "nearest" });
  }

  return (
    <Dialog title={t("Find a command")} onClose={onClose} onOk={() => found[at] && runFound(found[at].feature, onClose)} okLabel={t("Run")} okDisabled={!found[at]} className="dlg-find">
      <input
        className="dlg-input"
        type="text"
        role="combobox"
        aria-label={t("Command name")}
        aria-expanded={found.length > 0}
        aria-controls="find-command-list"
        aria-activedescendant={found[at] ? `find-command-${at}` : undefined}
        placeholder={t("Type a few letters")}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }}
        onKeyDown={onKeyDown}
      />
      <div id="find-command-list" className="find-list" role="listbox" aria-label={t("Commands")}>
        {found.map(({ feature: f, path }, i) => {
          const Icon = f.icon;
          const soon = effectiveStatus(f) === "soon";
          const missing = missingFor(f, selected);
          return (
            <div
              key={f.id + path.join()}
              id={`find-command-${i}`}
              role="option"
              aria-selected={i === at}
              aria-disabled={missing !== null || undefined}
              className={`find-row${i === at ? " is-active" : ""}${missing ? " is-blocked" : ""}`}
              onPointerMove={() => setAt(i)}
              onClick={() => runFound(f, onClose)}
            >
              <Icon size={16} aria-hidden />
              <span className="find-name">
                {t(f.label)}
                {soon && <span className="soon-pill">{t("Soon")}</span>}
                <span className="find-path">{shownPath(path).join(" › ")}</span>
              </span>
              {missing && <span className="find-missing">{t(missing).replace(/\.$/, "")}</span>}
              {shortcutOf(f) && <kbd className="find-key">{shortcutOf(f)}</kbd>}
            </div>
          );
        })}
        {query.trim() !== "" && found.length === 0 && <p className="dlg-muted">{t("No command has these letters in its name or place.")}</p>}
      </div>
    </Dialog>
  );
}
