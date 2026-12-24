import { useMemo, useState, type KeyboardEvent } from "react";
import { activate, blockedReason, effectiveStatus, type Feature } from "../features";
import { findCommands } from "../menus/places";
import { useStore } from "../store";
import { Dialog } from "./Dialog";
import "./findCommand.css";

/** Help › Find a command (S): type a few letters, see each match with where it lives, and run it. */
export function FindCommandDialog({ onClose }: { onClose(): void }) {
  const hideSoon = useStore((s) => s.hideSoon);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const found = useMemo(() => findCommands(query, hideSoon), [query, hideSoon]);

  function run(f: Feature) {
    // Closed first: the command may open a dialog of its own.
    onClose();
    activate(f);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const next = Math.min(found.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
    setAt(next);
    document.getElementById(`find-command-${next}`)?.scrollIntoView({ block: "nearest" });
  }

  return (
    <Dialog title="Find a command" onClose={onClose} onOk={() => found[at] && run(found[at].feature)} okLabel="Run" okDisabled={!found[at]} className="dlg-find">
      <input
        className="dlg-input"
        type="text"
        role="combobox"
        aria-label="Command name"
        aria-expanded={found.length > 0}
        aria-controls="find-command-list"
        aria-activedescendant={found[at] ? `find-command-${at}` : undefined}
        placeholder="Type a few letters"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }}
        onKeyDown={onKeyDown}
      />
      <div id="find-command-list" className="find-list" role="listbox" aria-label="Commands">
        {found.map(({ feature: f, path }, i) => {
          const Icon = f.icon;
          const soon = effectiveStatus(f) === "soon";
          return (
            <div
              key={f.id + path.join()}
              id={`find-command-${i}`}
              role="option"
              aria-selected={i === at}
              aria-disabled={blockedReason(f) !== null || undefined}
              className={`find-row${i === at ? " is-active" : ""}`}
              onPointerMove={() => setAt(i)}
              onClick={() => run(f)}
            >
              <Icon size={16} aria-hidden />
              <span className="find-name">
                {f.label}
                {soon && <span className="soon-pill">Soon</span>}
                <span className="find-path">{path.join(" › ")}</span>
              </span>
              {f.shortcut && <kbd className="find-key">{f.shortcut}</kbd>}
            </div>
          );
        })}
        {query.trim() !== "" && found.length === 0 && <p className="dlg-muted">No command has these letters in its name or place.</p>}
      </div>
    </Dialog>
  );
}
