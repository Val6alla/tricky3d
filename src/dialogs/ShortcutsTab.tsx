// Settings › Shortcuts: every key of src/shortcuts.ts by group, with a search. Click a key and press the new one.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { RotateCcw, X } from "lucide-react";
import { effectiveStatus, featureById } from "../features";
import {
  GROUP_LABELS,
  SHORTCUTS,
  allKeys,
  defaultKeys,
  isFixed,
  keyText,
  readKey,
  setOverrides,
  shortcutById,
  takenBy,
  useShortcuts,
  withKeys,
  type Overrides,
  type Shortcut,
  type ShortcutGroup,
} from "../shortcuts";
import "./shortcuts.css";
import { t } from "../texts";

const englishName = (s: Shortcut): string => s.name ?? featureById(s.id)?.label ?? s.id;
export const nameOf = (s: Shortcut): string => t(englishName(s)).replace(/…$/, "");

/** The commands whose name or key has every word of the search. */
export function findShortcuts(query: string, overrides: Overrides): Shortcut[] {
  const keys = allKeys(overrides);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return SHORTCUTS.filter((s) => {
    const text = [nameOf(s), englishName(s), ...keys.get(s.id)!.map((k) => keyText(k)), ...(s.always ?? []).map((k) => keyText(k))].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** A key that another command has: asked before it moves. */
interface Question {
  id: string;
  key: string;
  owner: Shortcut;
  /** The command's keys if the answer is yes. */
  keys: string[];
}

export function ShortcutsTab() {
  const overrides = useShortcuts((s) => s.overrides);
  const [query, setQuery] = useState("");
  /** The key being set: the command and which of its keys. */
  const [setting, setSetting] = useState<{ id: string; at: number } | null>(null);
  const [refused, setRefused] = useState<{ id: string; text: string } | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [askAll, setAskAll] = useState(false);
  const keys = allKeys(overrides);
  const found = findShortcuts(query, overrides);

  function clear() {
    setSetting(null);
    setRefused(null);
    setQuestion(null);
    setAskAll(false);
  }

  /** Gives the command these keys, or asks first when another command has the new one. */
  function give(id: string, next: string[], key: string | undefined) {
    clear();
    const owner = key === undefined ? null : takenBy(overrides, id, key);
    if (owner && key !== undefined) setQuestion({ id, key, owner, keys: next });
    else setOverrides(withKeys(overrides, id, next));
  }

  function onKey(e: KeyboardEvent, s: Shortcut, at: number) {
    // Nothing pressed here reaches the window's own shortcuts, the dialog's Esc or the webview.
    e.stopPropagation();
    e.preventDefault();
    if (e.repeat) return;
    if (e.key === "Escape") return clear();
    const read = readKey(e.nativeEvent);
    if (!read) return setRefused({ id: s.id, text: t("Hold it and press another key: Ctrl, Shift, Alt or Cmd alone cannot be a shortcut.") });
    if ("refused" in read) return setRefused({ id: s.id, text: read.refused });
    const next = [...keys.get(s.id)!];
    next[at] = read.key;
    give(s.id, [...new Set(next)], read.key);
  }

  function reset(s: Shortcut) {
    const next = defaultKeys(s);
    give(s.id, next, next.find((k) => takenBy(overrides, s.id, k)));
  }

  return (
    <div
      className="sc"
      onKeyDown={(e) => {
        // Esc answers an open question with no, before it closes the window.
        if (e.key !== "Escape" || !(question || refused || askAll)) return;
        e.stopPropagation();
        e.preventDefault();
        clear();
      }}
    >
      <input
        className="dlg-input"
        type="search"
        aria-label={t("Search the shortcuts")}
        placeholder={t("Search by name or key")}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        // Enter would close the window.
        onKeyDown={(e) => e.key === "Enter" && e.stopPropagation()}
      />
      <div className="sc-list">
        {(Object.keys(GROUP_LABELS) as ShortcutGroup[]).map((group) => {
          const rows = found.filter((s) => s.group === group);
          if (rows.length === 0) return null;
          return (
            <section key={group} aria-label={t(GROUP_LABELS[group])}>
              <h3 className="dlg-section-title">{t(GROUP_LABELS[group])}</h3>
              <ul className="sc-rows">
                {rows.map((s) => (
                  <Row
                    key={s.id}
                    s={s}
                    keys={keys.get(s.id)!}
                    setting={setting?.id === s.id ? setting.at : null}
                    refused={refused?.id === s.id ? refused.text : null}
                    question={question?.id === s.id ? question : null}
                    onStart={(at) => {
                      clear();
                      setSetting({ id: s.id, at });
                    }}
                    onKey={(e, at) => onKey(e, s, at)}
                    onCancel={clear}
                    onRemove={(key) => give(s.id, keys.get(s.id)!.filter((k) => k !== key), undefined)}
                    onReset={() => reset(s)}
                    onMove={() => {
                      if (question) setOverrides(withKeys(overrides, s.id, question.keys));
                      clear();
                    }}
                  />
                ))}
              </ul>
            </section>
          );
        })}
        {found.length === 0 && <p className="dlg-muted">{t("No shortcut has these letters in its name or key.")}</p>}
      </div>
      {askAll ? (
        <div className="sc-ask" role="alert">
          <span>{t("Set every key back to its default?")}</span>
          <button
            type="button"
            className="dlg-btn"
            autoFocus
            onClick={() => {
              setOverrides({});
              clear();
            }}
          >
            {t("Reset all")}
          </button>
          <button type="button" className="dlg-btn" onClick={clear}>
            {t("Keep them")}
          </button>
        </div>
      ) : (
        <div className="sc-ask">
          <span className="dlg-muted">{t("Click a key, then press the new one.")}</span>
          <button
            type="button"
            className="dlg-btn"
            disabled={Object.keys(overrides).length === 0}
            onClick={() => {
              clear();
              setAskAll(true);
            }}
          >
            {t("Reset all…")}
          </button>
        </div>
      )}
    </div>
  );
}

interface RowProps {
  s: Shortcut;
  keys: readonly string[];
  setting: number | null;
  refused: string | null;
  question: Question | null;
  onStart(at: number): void;
  onKey(e: KeyboardEvent, at: number): void;
  onCancel(): void;
  onRemove(key: string): void;
  onReset(): void;
  onMove(): void;
}

function Row({ s, keys, setting, refused, question, onStart, onKey, onCancel, onRemove, onReset, onMove }: RowProps) {
  const name = nameOf(s);
  const feature = featureById(s.id);
  const changed = !isFixed(s) && defaultKeys(s).join("\n") !== keys.join("\n");
  const shown: (string | null)[] = keys.length ? [...keys] : [null];
  return (
    <li className="sc-row">
      <span className="sc-name">
        {name}
        {feature && effectiveStatus(feature) === "soon" && <span className="soon-pill">{t("Soon")}</span>}
      </span>
      <span className="sc-keys">
        {!isFixed(s) &&
          shown.map((key, at) => (
            <span key={at} className="sc-key">
              <KeyButton
                label={key === null ? t("{name}: no key", { name }) : `${name}: ${keyText(key)}`}
                text={setting === at ? t("Press a key…") : key === null ? t("No key") : keyText(key)}
                setting={setting === at}
                none={key === null}
                onStart={() => onStart(at)}
                onKey={(e) => onKey(e, at)}
                onCancel={onCancel}
              />
              {key !== null && setting !== at && (
                <button type="button" className="sc-remove" title={t("Take {key} away from this command", { key: keyText(key) })} aria-label={t("Take {key} away from {name}", { key: keyText(key), name })} onClick={() => onRemove(key)}>
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </span>
          ))}
        {s.always?.map((k) => (
          <kbd key={k} className="sc-fixed" title={t("This key cannot be changed.")}>
            {keyText(k)}
          </kbd>
        ))}
      </span>
      {/* Always there, so that the keys of all rows stay in line. */}
      <button type="button" className="sc-reset" style={changed ? undefined : { visibility: "hidden" }} title={t("Back to the default")} aria-label={t("Reset {name}", { name })} onClick={onReset}>
        <RotateCcw size={13} aria-hidden="true" />
      </button>
      {refused && (
        <span className="sc-note is-refused" role="alert">
          {refused}
        </span>
      )}
      {question && (
        <span className="sc-note" role="alert">
          {t("{key} is the key for “{name}”.", { key: keyText(question.key), name: nameOf(shortcutById(question.owner.id)!) })}
          <button type="button" className="dlg-btn" autoFocus onClick={onMove}>
            {t("Move it here")}
          </button>
          <button type="button" className="dlg-btn" onClick={onCancel}>
            {t("Leave it")}
          </button>
        </span>
      )}
    </li>
  );
}

function KeyButton({ label, text, setting, none, onStart, onKey, onCancel }: { label: string; text: string; setting: boolean; none: boolean; onStart(): void; onKey(e: KeyboardEvent): void; onCancel(): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  // Safari's engine does not focus a button that is clicked.
  useEffect(() => {
    if (setting) ref.current?.focus();
  }, [setting]);
  return (
    <button
      ref={ref}
      type="button"
      className={`sc-button${setting ? " is-setting" : ""}${none ? " is-none" : ""}`}
      aria-label={setting ? undefined : label}
      onClick={() => !setting && onStart()}
      onKeyDown={(e) => setting && onKey(e)}
      // Space and Enter act on a button when they are let go.
      onKeyUp={(e) => setting && e.preventDefault()}
      onBlur={() => setting && onCancel()}
    >
      {text}
    </button>
  );
}
