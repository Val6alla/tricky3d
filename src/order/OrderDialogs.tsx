// The windows of Group, Rename group, Rename by pattern, Select by property and Change display colour.
import { useId, useMemo, useState } from "react";
import { Dialog } from "../dialogs/Dialog";
import { SelectRow } from "../dialogs/fields";
import "../dialogs/transform.css";
import { formatCount } from "../info";
import { answerPrompt } from "../dialogs/PlacePromptDialog";
import { TYPE_NAMES } from "../dialogs/ExportOptionsDialog";
import { EXPORT_TYPES } from "../io/exportTypes";
import type { ExportType } from "../io/ipc";
import { PART_COLORS, useStore, type ExportOptions, type Part, type SelectMode } from "../store";
import type { ManyExport } from "../ui";
import { parseField } from "../transformTools";
import { DEFAULT_PATTERN, PATTERN_HELP, patternNames, patternProblem, type NamePattern } from "./names";
import { ANY, hasRules, matching, NO_RULES, prepare, type Damage, type Range, type Rules } from "./rules";
import { freshGroupName, groupNames, groupSelected, renameByPattern, renameGroup, selectedParts, setDisplayColour, treeOrder } from "./session";
import "./order.css";
import { msg, t, tn } from "../texts";

const count = (n: number) => tn("{n} part", "{n} parts", n, { n: formatCount(n) });

function TextRow({ label, value, list, onChange }: { label: string; value: string; list?: readonly string[]; onChange(value: string): void }) {
  const id = useId();
  return (
    <label className="dlg-field">
      <span className="dlg-label">{label}</span>
      <input className="dlg-input" type="text" spellCheck={false} value={value} list={list ? id : undefined} onChange={(e) => onChange(e.target.value)} />
      {list && (
        <datalist id={id}>
          {list.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      )}
    </label>
  );
}

/** Group selected parts, or with `rename` a group's new name. */
export function GroupDialog({ rename, onClose }: { rename?: string; onClose(): void }) {
  const parts = useStore((s) => s.parts);
  const n = useStore((s) => s.selection.length);
  const [name, setName] = useState(() => rename ?? freshGroupName(parts));
  const known = groupNames(parts).filter((g) => g !== rename);
  const joins = known.includes(name.trim());
  function ok() {
    if (rename === undefined) groupSelected(name);
    else renameGroup(rename, name);
    onClose();
  }
  return (
    <Dialog title={rename === undefined ? t("Group {parts}", { parts: count(n) }) : t("Rename group")} onClose={onClose} onOk={ok} okDisabled={name.trim() === ""}>
      <TextRow label={t("Name")} value={name} list={known} onChange={setName} />
      {joins && <p className="dlg-note">{t("There is a group with this name: the parts join it.")}</p>}
    </Dialog>
  );
}

const SHOWN_NAMES = 6;

/** The rows of a name pattern with the names it makes, and what they stand at. `extension`: of the files they name. */
function usePattern(parts: readonly Part[], first: NamePattern, extension = "") {
  const [pattern, setPattern] = useState(first);
  const [start, setStart] = useState(String(first.start));
  const now = { ...pattern, start: parseField(start) };
  const problem = patternProblem(now);
  const names = problem ? [] : patternNames(parts, now);
  const same = names.length - new Set(names).size;
  const rows = (
    <>
      <TextRow label={t("Pattern")} value={pattern.pattern} onChange={(v) => setPattern({ ...pattern, pattern: v })} />
      <p className="dlg-note">{t(PATTERN_HELP)}</p>
      <TextRow label={t("First number")} value={start} onChange={setStart} />
      <TextRow label={t("Find in the names")} value={pattern.find} onChange={(v) => setPattern({ ...pattern, find: v })} />
      <TextRow label={t("Replace with")} value={pattern.replace} onChange={(v) => setPattern({ ...pattern, replace: v })} />
      {problem ? (
        <p className="dlg-error">{problem}</p>
      ) : (
        <ul className="od-names" aria-label={t("New names")}>
          {names.slice(0, SHOWN_NAMES).map((name, i) => (
            <li key={parts[i].id}>
              <span>{parts[i].name}</span> → <b>
                {name}
                {extension}
              </b>
            </li>
          ))}
          {names.length > SHOWN_NAMES && <li>{t("and {n} more", { n: names.length - SHOWN_NAMES })}</li>}
        </ul>
      )}
      {same > 0 && <p className="dlg-note">{t("Some parts get the same name. Put {number} in the pattern to tell them apart.", { number: "{n}" })}</p>}
    </>
  );
  return { rows, pattern: now, problem };
}

export function RenamePatternDialog({ onClose }: { onClose(): void }) {
  const parts = useMemo(() => treeOrder(selectedParts()), []);
  const { rows, pattern, problem } = usePattern(parts, DEFAULT_PATTERN);
  function ok() {
    renameByPattern(pattern);
    onClose();
  }
  return (
    <Dialog title={t("Rename {parts}", { parts: count(parts.length) })} onClose={onClose} onOk={ok} okLabel={t("Rename")} okDisabled={problem !== null}>
      {rows}
    </Dialog>
  );
}

const TYPES = EXPORT_TYPES.map((t) => [t, `${TYPE_NAMES[t]} (*.${t})`] as const);
/** The pattern of the last export of many parts, until tricky3D closes. */
let lastPattern = DEFAULT_PATTERN;

export function ExportManyDialog({ parts, options, resolve, onClose }: { parts: Part[]; options: ExportOptions; resolve(answer: ManyExport | null): void; onClose(): void }) {
  const [type, setType] = useState(options.type);
  const [stl, setStl] = useState(options.stl);
  const { rows, pattern, problem } = usePattern(parts, lastPattern, `.${type}`);
  function ok() {
    lastPattern = pattern;
    answerPrompt(resolve, onClose, { type, stl, pattern });
  }
  return (
    <Dialog title={t("Export {parts}, one file each", { parts: count(parts.length) })} onClose={() => answerPrompt(resolve, onClose, null)} onOk={ok} okLabel={t("Continue")} okDisabled={problem !== null}>
      <SelectRow<ExportType> label={t("File type")} value={type} options={TYPES} onChange={setType} />
      {type === "stl" && <SelectRow<ExportOptions["stl"]> label={t("STL type")} value={stl} options={[["binary", t("Binary")], ["ascii", "ASCII"]]} onChange={setStl} />}
      {rows}
      <p className="dlg-note">{t("Each part is written exactly where it sits on the platform. Pick the folder in the next dialog.")}</p>
    </Dialog>
  );
}

/** Two fields' text as a range; undefined when one is not a number. */
function rangeOf([lo, hi]: [string, string]): Range | undefined {
  const one = (t: string) => (t.trim() === "" ? null : parseField(t));
  const r: Range = [one(lo), one(hi)];
  return r.some((v) => v !== null && !Number.isFinite(v)) ? undefined : r;
}

const RANGES = [
  ["size", msg("Longest side (mm)")],
  ["volume", msg("Volume (mm³)")],
  ["shells", msg("Shells")],
  ["triangles", msg("Triangles")],
] as const;
const ANY_GROUP = "any";

export function SelectByPropertyDialog({ onClose }: { onClose(): void }) {
  const parts = useStore((s) => s.parts);
  const groups = useMemo(() => groupNames(parts), [parts]);
  const [name, setName] = useState("");
  const [ranges, setRanges] = useState<Record<(typeof RANGES)[number][0], [string, string]>>({ size: ["", ""], volume: ["", ""], shells: ["", ""], triangles: ["", ""] });
  const [damage, setDamage] = useState<Damage>("any");
  const [group, setGroup] = useState(ANY_GROUP);
  const [mode, setMode] = useState<SelectMode | "remove">("replace");
  const [found, setFound] = useState<string | null>(null);

  const read = RANGES.map(([key]) => rangeOf(ranges[key]));
  const bad = read.includes(undefined);
  const [size, volume, shells, triangles] = read.map((r) => r ?? ANY);
  const rules: Rules = { ...NO_RULES, name, size, volume, shells, triangles, damage, group: group === ANY_GROUP ? null : group.slice(1) };
  const some = hasRules(rules);

  async function ok() {
    setFound(t("Measuring the parts…"));
    await prepare(parts, rules);
    const { select, selection, parts: now } = useStore.getState();
    const ids = matching(now, rules).map((p) => p.id);
    if (ids.length === 0) return setFound(t("No part fits."));
    if (mode === "remove") select(selection.filter((id) => !ids.includes(id)), "replace");
    else select(ids, mode);
    onClose();
  }

  return (
    <Dialog title={t("Select by property")} onClose={onClose} onOk={() => void ok()} okLabel={t("Select")} okDisabled={bad || !some}>
      <TextRow label={t("Name contains")} value={name} onChange={setName} />
      {RANGES.map(([key, label], i) => (
        <div className="od-range" key={key} role="group" aria-label={t(label)}>
          <span className="dlg-label">{t(label)}</span>
          {[0, 1].map((k) => (
            <input
              key={k}
              className="dlg-input tf-num"
              type="text"
              inputMode="decimal"
              placeholder={k === 0 ? t("from") : t("to")}
              aria-label={k === 0 ? t("{label} from", { label: t(label) }) : t("{label} to", { label: t(label) })}
              aria-invalid={read[i] === undefined || undefined}
              value={ranges[key][k]}
              onChange={(e) => setRanges({ ...ranges, [key]: k === 0 ? [e.target.value, ranges[key][1]] : [ranges[key][0], e.target.value] })}
            />
          ))}
        </div>
      ))}
      <SelectRow<Damage> label={t("Damage")} value={damage} options={[["any", t("Any")], ["damaged", t("Needs repair")], ["fine", t("Closed and fine")]]} onChange={setDamage} />
      {groups.length > 0 && <SelectRow label={t("Group")} value={group} options={[[ANY_GROUP, t("Any")], [" ", t("In no group")], ...groups.map((g) => [` ${g}`, g] as const)]} onChange={setGroup} />}
      <SelectRow<SelectMode | "remove"> label={t("Then")} value={mode} options={[["replace", t("Select only these")], ["add", t("Add them to the selection")], ["remove", t("Take them out of the selection")]]} onChange={setMode} />
      <p className="dlg-note">{found ?? t("A part has to fit every line you fill in. In the name, * stands for anything.")}</p>
    </Dialog>
  );
}

export function DisplayColourDialog({ onClose }: { onClose(): void }) {
  const parts = useMemo(selectedParts, []);
  const [color, setColor] = useState(parts[0]?.color ?? PART_COLORS[0]);
  function ok() {
    setDisplayColour(color);
    onClose();
  }
  return (
    <Dialog title={t("Colour of {parts}", { parts: count(parts.length) })} onClose={onClose} onOk={ok}>
      <div className="od-colours" role="group" aria-label={t("Colours")}>
        {PART_COLORS.map((c) => (
          <button key={c} type="button" className="od-colour" aria-label={c} aria-pressed={c === color} style={{ background: c }} onClick={() => setColor(c)} />
        ))}
      </div>
      <label className="tf-row">
        <span className="dlg-label">{t("Any colour")}</span>
        <input type="color" className="od-pick" value={color} onChange={(e) => setColor(e.target.value)} />
      </label>
    </Dialog>
  );
}
