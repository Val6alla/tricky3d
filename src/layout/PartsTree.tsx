import { memo, useMemo, useRef, useState, useEffect, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowDownToDot,
  ArrowUpFromLine,
  Boxes,
  ChartArea,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleX,
  ClipboardList,
  Construction,
  Crosshair,
  Diff,
  Eye,
  EyeOff,
  Grid3x3,
  Image,
  Layers,
  ListOrdered,
  Lock,
  LockOpen,
  Ruler,
  RulerDimensionLine,
  SunDim,
  Tag,
  Tags,
  TriangleAlert,
  Type,
  Unlink,
  Wrench,
  X,
} from "lucide-react";
import { partCollision, useCollisions } from "../analysis/collisions";
import { closeAnalysisView, deleteAnalysis, showAnalysis, useAnalysis } from "../analysis/session";
import { KIND_LABELS as ANALYSIS_LABELS, type AnalysisKind, type PartAnalysis } from "../analysis/types";
import { removeLabel, selectLabel } from "../label/session";
import { useLabel } from "../label/store";
import { KIND_LABELS, shapeText, type PlacedLabel } from "../label/types";
import { lodText } from "../lod/copies";
import { pieceText } from "../loose/carry";
import { dismissLoose, keptWhileShown, loosePieces, toggleLoose, useLoose } from "../loose/pieces";
import { deleteMeasurement, isMeasureOpen, openMeasure, selectMeasurement } from "../measure/session";
import { useMeasure } from "../measure/store";
import { toolById } from "../measure/tools";
import type { Measurement } from "../measure/types";
import "../order/order.css";
import { headingOf, treeOrder, ZONES } from "../order/session";
import { badgeText, cachedCheck, useBadges } from "../repair/badges";
import { enterRepair, isRepairing } from "../repair/session";
import { useRepair } from "../repair/store";
import type { LoosePiece } from "../repair/types";
import { isKeyFor, shortcutText } from "../shortcuts";
import { realParts, selectMode, useStore, type Part } from "../store";
import { toast, useUi } from "../ui";
import { msg, t, useLanguage } from "../texts";

const PARTS_KEY = "root:parts";
const SLICES_KEY = "root:slices";
const LATTICES_KEY = "root:lattices";
/** The "Part repair" row's key is this followed by the repaired part's id. */
const REPAIR_KEY = "repair:";
/** A "Measurement" row's key is this followed by the measurement's id. */
const MEASURE_KEY = "measure:";
/** The "Generate label" row's key, and a placed label's (followed by its id). */
const LABELS_KEY = "labels:";
const LABEL_KEY = "label:";
/** A part's "Part analysis" row's key (followed by the part's id), and an analysis row's (followed by its id). */
const ANALYSES_KEY = "analyses:";
const ANALYSIS_KEY = "analysis:";

/** A part's "Loose pieces" row's key (followed by the part's id), and a piece's (by the part's id and its number). */
const LOOSE_KEY = "loose:";
const PIECE_KEY = "piece:";
/** A group's row's key (followed by its name). */
const GROUP_KEY = "group:";

/** `.ptree-row` height and `.ptree` top padding in layout.css. */
const ROW_HEIGHT = 26;
const TREE_PADDING = 6;
/** List rows drawn beyond each edge of the view, so the arrow keys always find a drawn neighbour to focus. */
const OVERSCAN = 20;

/**
 * The list rows [first, end) a tree scrolled to `scrollTop` and `height` px tall needs to draw, out of `count`
 * (rowCount). Only those are rendered: Split shells can make thousands of parts, and drawing a row for each
 * blocked the window for seconds. List rows start below the Parts row.
 */
export function visibleRange(count: number, scrollTop: number, height: number): [number, number] {
  const top = scrollTop - TREE_PADDING - ROW_HEIGHT;
  const first = Math.min(count, Math.max(0, Math.floor(top / ROW_HEIGHT) - OVERSCAN));
  const end = Math.min(count, Math.max(0, Math.ceil((top + height) / ROW_HEIGHT) + OVERSCAN));
  return [first, Math.max(first, end)];
}

/**
 * A row of the part list: the part at `index`, ("repair") the "Part repair" row under that part, ("measurement") its
 * measurement number `measure`, ("labels") the "Generate label" row of label generation, ("label") its placed
 * label number `measure`, ("loose") the part's "Loose pieces" row, ("piece") its loose piece number `measure`,
 * ("analyses") the part's "Part analysis" row, or ("analysis") its analysis number `measure`.
 */
export interface ListRow {
  kind: "part" | "repair" | "measurement" | "labels" | "label" | "analyses" | "analysis" | "loose" | "piece" | "group";
  index: number;
  measure?: number;
}

/** The groups' rows: `heads[i]` when a group starts at part i, `hidden[i]` when part i is in a folded one. */
export interface GroupRows {
  heads: readonly boolean[];
  hidden: readonly boolean[];
}

/** Label generation's rows: under the part at `at`, a "Generate label" row and `count` labels. */
export interface LabelRows {
  at: number;
  count: number;
}

/**
 * How many rows the part list has: one per part, plus "Part repair" while the part at `repairAt` is repaired (-1:
 * none), plus a row per measurement (`measured[i]` under part i), plus label generation's rows, plus for a part with
 * analyses (`analysed[i]` of them) a "Part analysis" row and one per analysis, and the same for its loose pieces
 * (`loose[i]` of them).
 */
export function rowCount(
  parts: number,
  repairAt: number,
  measured: readonly number[] = [],
  labels: LabelRows | null = null,
  analysed: readonly number[] = [],
  loose: readonly number[] = [],
  groups: GroupRows | null = null,
): number {
  if (groups) {
    let n = 0;
    for (let i = 0; i < parts; i++) {
      if (groups.heads[i]) n++;
      if (groups.hidden[i]) continue;
      n += 1 + (i === repairAt ? 1 : 0) + (i === labels?.at ? 1 + labels.count : 0) + (measured[i] ?? 0);
      for (const rows of [analysed[i] ?? 0, loose[i] ?? 0]) if (rows > 0) n += 1 + rows;
    }
    return n;
  }
  const headed = (n: number, a: number) => n + (a > 0 ? 1 + a : 0);
  const extra =
    measured.reduce((n, m) => n + m, 0) +
    analysed.reduce(headed, 0) +
    loose.reduce(headed, 0) +
    (labels && labels.at >= 0 && labels.at < parts ? 1 + labels.count : 0);
  return (repairAt >= 0 && repairAt < parts ? parts + 1 : parts) + extra;
}

/**
 * The list rows [first, end) as parts, the "Part repair" row, which follows the part at `repairAt` (-1: none), and
 * each part's measurement rows after it (and after its "Part repair" row). Every row keeps the one height
 * visibleRange counts with.
 */
export function rowsInRange(
  parts: number,
  repairAt: number,
  first: number,
  end: number,
  measured: readonly number[] = [],
  labels: LabelRows | null = null,
  analysed: readonly number[] = [],
  loose: readonly number[] = [],
  groups: GroupRows | null = null,
): ListRow[] {
  if (groups || measured.some((m) => m > 0) || analysed.some((a) => a > 0) || loose.some((l) => l > 0) || labels) {
    const rows: ListRow[] = [];
    let r = 0;
    for (let i = 0; i < parts && r < end; i++) {
      if (groups?.heads[i]) {
        if (r >= first && r < end) rows.push({ kind: "group", index: i });
        r++;
      }
      if (groups?.hidden[i]) continue;
      const block: ListRow[] = [{ kind: "part", index: i }];
      if (i === repairAt) block.push({ kind: "repair", index: i });
      if (i === labels?.at) {
        block.push({ kind: "labels", index: i });
        for (let k = 0; k < labels.count; k++) block.push({ kind: "label", index: i, measure: k });
      }
      if ((loose[i] ?? 0) > 0) {
        block.push({ kind: "loose", index: i });
        for (let k = 0; k < loose[i]; k++) block.push({ kind: "piece", index: i, measure: k });
      }
      if ((analysed[i] ?? 0) > 0) {
        block.push({ kind: "analyses", index: i });
        for (let k = 0; k < analysed[i]; k++) block.push({ kind: "analysis", index: i, measure: k });
      }
      for (let k = 0; k < (measured[i] ?? 0); k++) block.push({ kind: "measurement", index: i, measure: k });
      for (const row of block) {
        if (r >= first && r < end) rows.push(row);
        r++;
      }
    }
    return rows;
  }
  const count = rowCount(parts, repairAt);
  const extra = count > parts;
  const rows: ListRow[] = [];
  for (let r = Math.max(0, first); r < Math.min(end, count); r++) {
    if (!extra || r <= repairAt) rows.push({ kind: "part", index: r });
    else if (r === repairAt + 1) rows.push({ kind: "repair", index: repairAt });
    else rows.push({ kind: "part", index: r - 1 });
  }
  return rows;
}

/** The tree's scroll position and height, followed as it scrolls and resizes. */
function useScrollView(ref: RefObject<HTMLDivElement | null>) {
  // Before the first measurement assume the window's height, so a short list draws whole at once.
  const [view, setView] = useState(() => ({ top: 0, height: typeof window === "undefined" ? 800 : window.innerHeight }));
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () =>
      setView((v) => (v.top === el.scrollTop && v.height === el.clientHeight ? v : { top: el.scrollTop, height: el.clientHeight }));
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [ref]);
  return view;
}

/** Moves keyboard focus to the previous or next focusable row of the tree. */
function focusSibling(row: HTMLElement, step: 1 | -1) {
  const tree = row.closest('[role="tree"]');
  if (!tree) return;
  const rows = Array.from(tree.querySelectorAll<HTMLElement>('[role="treeitem"]:not([aria-disabled="true"])'));
  rows[rows.indexOf(row) + step]?.focus();
}

/** The right-click menu of a heading of the tree. In repair mode the parts stay as they are, so there is none. */
const headingMenu = (place: "parts" | "slices") => (e: MouseEvent) => {
  e.preventDefault();
  if (!isRepairing()) useUi.getState().openContextMenu({ x: e.clientX, y: e.clientY, point: null, place });
};

const stop = (e: MouseEvent) => e.stopPropagation();

// Memoised so a splitter drag, which re-renders the Sidebar on every move, skips the whole tree.
export const PartsTree = memo(function PartsTree() {
  useLanguage();
  const listed = useStore((s) => s.parts);
  const parts = useMemo(() => treeOrder(listed), [listed]);
  const made = realParts(parts).length;
  const selection = useStore((s) => s.selection);
  const hideSoon = useStore((s) => s.hideSoon);
  const repairId = useRepair((s) => s.session?.partId ?? null);
  // The damage badges come from a cache outside React; each check result bumps this version and redraws the rows.
  useBadges((s) => s.version);
  // The same for the loose pieces, which are looked for again after an edit.
  const looseVersion = useLoose((l) => l.version);
  const shownPiece = useLoose((l) => l.shown?.piece ?? null);
  const [expanded, setExpanded] = useState(true);
  /** Parts whose own rows (loose pieces, analyses, measurements) are folded away. */
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [foldedGroups, setFoldedGroups] = useState<ReadonlySet<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  // Roving tabindex: only one row is in the Tab order; arrow keys move between rows.
  const [activeKey, setActiveKey] = useState(PARTS_KEY);
  const treeRef = useRef<HTMLDivElement>(null);
  const view = useScrollView(treeRef);

  const selected = useMemo(() => new Set(selection), [selection]);
  const repairAt = useMemo(() => (repairId === null ? -1 : parts.findIndex((p) => p.id === repairId)), [parts, repairId]);
  const measured = useMemo(() => parts.map((p) => (folded.has(p.id) ? 0 : (p.measurements?.length ?? 0))), [parts, folded]);
  const analysed = useMemo(() => parts.map((p) => (folded.has(p.id) ? 0 : (p.analyses?.length ?? 0))), [parts, folded]);
  const loose = useMemo(() => parts.map((p) => (folded.has(p.id) ? 0 : loosePieces(p).length)), [parts, folded, looseVersion]);
  const shownAnalysis = useAnalysis((a) => a.shown?.id ?? null);
  const labelSession = useLabel((l) => l.session);
  const labelRows = useMemo(() => {
    const at = labelSession ? parts.findIndex((p) => p.id === labelSession.partId) : -1;
    return at >= 0 && labelSession ? { at, count: labelSession.labels.length } : null;
  }, [parts, labelSession]);
  const groups = useMemo((): GroupRows | null => {
    if (!parts.some(headingOf)) return null;
    return {
      heads: parts.map((p, i) => !!headingOf(p) && headingOf(p) !== (i > 0 ? headingOf(parts[i - 1]) : undefined)),
      hidden: parts.map((p) => foldedGroups.has(headingOf(p) ?? "")),
    };
  }, [parts, foldedGroups]);
  const rows = rowCount(parts.length, repairAt, measured, labelRows, analysed, loose, groups);
  const [first, end] = expanded ? visibleRange(rows, view.top, view.height) : [0, 0];
  const drawn = rowsInRange(parts.length, repairAt, first, end, measured, labelRows, analysed, loose, groups);
  const keyOf = (row: ListRow) =>
    row.kind === "group"
      ? GROUP_KEY + headingOf(parts[row.index])
    : row.kind === "part"
      ? parts[row.index].id
      : row.kind === "repair"
        ? REPAIR_KEY + parts[row.index].id
        : row.kind === "labels"
          ? LABELS_KEY
          : row.kind === "label"
            ? LABEL_KEY + (labelSession?.labels[row.measure ?? 0]?.id ?? "")
            : row.kind === "analyses"
              ? ANALYSES_KEY + parts[row.index].id
              : row.kind === "loose" || row.kind === "piece"
                ? `${row.kind === "loose" ? LOOSE_KEY : PIECE_KEY}${parts[row.index].id}:${row.measure ?? ""}`
              : row.kind === "analysis"
                ? ANALYSIS_KEY + (parts[row.index].analyses?.[row.measure ?? 0]?.id ?? "")
                : MEASURE_KEY + (parts[row.index].measurements?.[row.measure ?? 0]?.id ?? "");
  const rowKeys = [PARTS_KEY, ...drawn.map(keyOf), ...(hideSoon ? [] : [SLICES_KEY, LATTICES_KEY])];
  // A focused row scrolled out of the drawn range is gone, so Tab enters the tree at the Parts row instead.
  const tabKey = rowKeys.includes(activeKey) ? activeKey : PARTS_KEY;

  function onTreeKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const row = e.target as HTMLElement;
    if (row.getAttribute("role") !== "treeitem") return;
    e.preventDefault();
    focusSibling(row, e.key === "ArrowDown" ? 1 : -1);
  }

  return (
    <div ref={treeRef} className="ptree" role="tree" aria-label={t("Scene")} aria-multiselectable="true" onKeyDown={onTreeKeyDown}>
      <div
        className="ptree-row ptree-root"
        role="treeitem"
        aria-level={1}
        aria-expanded={expanded}
        tabIndex={tabKey === PARTS_KEY ? 0 : -1}
        onFocus={() => setActiveKey(PARTS_KEY)}
        onClick={() => setExpanded((v) => !v)}
        onContextMenu={headingMenu("parts")}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            setExpanded(e.key === "ArrowRight");
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
      >
        <span className="ptree-chevron" aria-hidden="true">
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
        <Boxes size={14} className="ptree-root-icon" />
        <span className="ptree-label">{t("Parts")}</span>
        <span className="ptree-count" aria-label={t("{n} parts", { n: made })}>
          {made}
        </span>
      </div>

      {expanded && parts.length === 0 && (
        <div className="ptree-empty" role="treeitem" aria-level={2} aria-disabled="true">
          {t("No parts yet. Use Add part, or drop mesh files on the view.")}
        </div>
      )}
      {first > 0 && <div role="presentation" style={{ height: first * ROW_HEIGHT }} />}
      {expanded &&
        drawn.map((row) => {
          const part = parts[row.index];
          const key = keyOf(row);
          if (row.kind === "group") {
            const name = headingOf(part) ?? "";
            return (
              <GroupRow
                key={key}
                name={name}
                parts={parts.filter((p) => headingOf(p) === name)}
                selected={selected}
                folded={foldedGroups.has(name)}
                onFold={() =>
                  setFoldedGroups((f) => {
                    const next = new Set(f);
                    if (!next.delete(name)) next.add(name);
                    return next;
                  })
                }
                tabbable={tabKey === key}
                onFocus={() => setActiveKey(key)}
              />
            );
          }
          if (row.kind === "labels") return <LabelGroupRow key={key} tabbable={tabKey === key} onFocus={() => setActiveKey(key)} />;
          if (row.kind === "loose") return <LooseGroupRow key={key} part={part} tabbable={tabKey === key} onFocus={() => setActiveKey(key)} />;
          if (row.kind === "piece") {
            const index = row.measure ?? 0;
            const piece = loosePieces(part)[index];
            return piece ? (
              <LooseRow key={key} part={part} piece={piece} index={index} selected={shownPiece === piece} tabbable={tabKey === key} onFocus={() => setActiveKey(key)} />
            ) : null;
          }
          if (row.kind === "analyses") return <AnalysisGroupRow key={key} part={part} tabbable={tabKey === key} onFocus={() => setActiveKey(key)} />;
          if (row.kind === "analysis") {
            const analysis = part.analyses?.[row.measure ?? 0];
            return analysis ? (
              <AnalysisRow
                key={key}
                part={part}
                analysis={analysis}
                selected={shownAnalysis === analysis.id}
                tabbable={tabKey === key}
                onFocus={() => setActiveKey(key)}
              />
            ) : null;
          }
          if (row.kind === "label") {
            const label = labelSession?.labels[row.measure ?? 0];
            return label ? (
              <LabelRow key={key} label={label} selected={labelSession?.selected === label.id} tabbable={tabKey === key} onFocus={() => setActiveKey(key)} />
            ) : null;
          }
          if (row.kind === "measurement") {
            const measurement = part.measurements?.[row.measure ?? 0];
            return measurement ? (
              <MeasurementRow key={key} part={part} measurement={measurement} number={(row.measure ?? 0) + 1} tabbable={tabKey === key} onFocus={() => setActiveKey(key)} />
            ) : null;
          }
          return row.kind === "repair" ? (
            <RepairRow key={key} part={part} tabbable={tabKey === key} onFocus={() => setActiveKey(key)} />
          ) : (
            <PartRow
              key={key}
              part={part}
              position={row.index + 1}
              count={parts.length}
              selected={selected.has(part.id)}
              repairing={row.index === repairAt}
              editing={editingId === part.id}
              tabbable={tabKey === key}
              onFocus={() => setActiveKey(key)}
              folded={folded.has(part.id)}
              onFold={() =>
                setFolded((f) => {
                  const next = new Set(f);
                  if (!next.delete(part.id)) next.add(part.id);
                  return next;
                })
              }
              onStartRename={() => setEditingId(part.id)}
              onEndRename={() => setEditingId(null)}
            />
          );
        })}
      {end < (expanded ? rows : 0) && <div role="presentation" style={{ height: (rows - end) * ROW_HEIGHT }} />}

      {!hideSoon && (
        <>
          <SoonRoot
            rowKey={SLICES_KEY}
            label={t("Slices")}
            icon={Layers}
            message={t("Slices are coming in a future version.")}
            tabbable={tabKey === SLICES_KEY}
            onFocus={setActiveKey}
            onContextMenu={headingMenu("slices")}
          />
          <SoonRoot
            rowKey={LATTICES_KEY}
            label={t("Lattices")}
            icon={Grid3x3}
            message={t("Lattices are coming in a future version.")}
            tabbable={tabKey === LATTICES_KEY}
            onFocus={setActiveKey}
          />
        </>
      )}
    </div>
  );
});

interface SoonRootProps {
  rowKey: string;
  label: string;
  icon: LucideIcon;
  message: string;
  tabbable: boolean;
  onFocus(key: string): void;
  onContextMenu?(e: MouseEvent): void;
}

function SoonRoot({ rowKey, label, icon: Icon, message, tabbable, onFocus, onContextMenu }: SoonRootProps) {
  return (
    <div
      className="ptree-row ptree-root is-soon"
      role="treeitem"
      aria-level={1}
      tabIndex={tabbable ? 0 : -1}
      title={message}
      onFocus={() => onFocus(rowKey)}
      onClick={() => toast(message)}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toast(message);
        }
      }}
    >
      <span className="ptree-chevron" aria-hidden="true" />
      <Icon size={14} className="ptree-root-icon" />
      <span className="ptree-label">{label}</span>
      <span className="soon-pill">{t("Soon")}</span>
    </div>
  );
}

export interface GroupRowProps {
  name: string;
  parts: readonly Part[];
  /** The selected parts' ids. */
  selected: ReadonlySet<string>;
  folded: boolean;
  tabbable: boolean;
  onFold(): void;
  onFocus(): void;
}

/** A group's row: a click selects its parts, the eye shows or hides them, the arrow folds them away. */
export function GroupRow({ name, parts, selected, folded, tabbable, onFold, onFocus }: GroupRowProps) {
  const zones = name === ZONES;
  const ids = parts.map((p) => p.id);
  const all = ids.every((id) => selected.has(id));
  const visible = parts.some((p) => p.visible);
  const { select, setPartsVisible } = useStore.getState();
  return (
    <div
      className={`ptree-row ptree-group-row${all ? " is-selected" : ""}`}
      role="treeitem"
      aria-level={2}
      aria-expanded={!folded}
      aria-selected={all}
      tabIndex={tabbable ? 0 : -1}
      title={zones ? t("Click to select the no-build zones. Packing keeps clear of them.") : (shortcutText("home.rename") ? t("Click to select the group's parts. {key} renames it.", { key: shortcutText("home.rename")! }) : t("Click to select the group's parts."))}
      onFocus={onFocus}
      onClick={(e) => {
        closeAnalysisView();
        select(ids, selectMode(e));
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (isRepairing()) return;
        select(ids, "replace");
        useUi.getState().openContextMenu({ x: e.clientX, y: e.clientY, point: null, place: zones ? "tree" : "group" });
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          select(ids, selectMode(e));
        } else if (isKeyFor("home.rename", e.nativeEvent)) {
          e.preventDefault();
          e.stopPropagation();
          if (!isRepairing() && !zones) useUi.getState().openDialog({ kind: "group", rename: name });
        } else if (e.key === (folded ? "ArrowRight" : "ArrowLeft")) {
          e.preventDefault();
          onFold();
        }
      }}
    >
      <button
        type="button"
        className="ptree-fold"
        tabIndex={-1}
        aria-label={folded ? t("Show the group's parts") : t("Fold the group")}
        onClick={(e) => {
          e.stopPropagation();
          onFold();
        }}
      >
        {folded ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
      </button>
      <button
        type="button"
        className={`ptree-icon ptree-eye is-${visible ? "visible" : "hidden"}`}
        tabIndex={-1}
        aria-label={visible ? t("Hide the group's parts") : t("Show the group's parts")}
        title={visible ? t("Click to hide the group's parts.") : t("Click to show the group's parts.")}
        onClick={(e) => {
          e.stopPropagation();
          setPartsVisible(ids, !visible);
        }}
      >
        {visible ? <Eye size={14} /> : <EyeOff size={14} />}
      </button>
      <span className="ptree-name">{zones ? t("No-build zones") : name}</span>
      <span className="ptree-count" aria-label={t("{n} parts", { n: parts.length })}>
        {parts.length}
      </span>
    </div>
  );
}

export interface PartRowProps {
  part: Part;
  /** 1-based place in the list, and the list's length: only some rows are drawn, so screen readers are told. */
  position: number;
  count: number;
  selected: boolean;
  /** The part is in repair mode: its "Part repair" row follows. */
  repairing: boolean;
  editing: boolean;
  tabbable: boolean;
  /** Its own rows (loose pieces, analyses, measurements) are folded away. */
  folded?: boolean;
  onFold?(): void;
  onFocus(): void;
  onStartRename(): void;
  onEndRename(): void;
}

/** A part's row: visibility, colour, name (double-click or F2 renames), damage badge and lock. */
export function PartRow({ part, position, count, selected, repairing, editing, tabbable, folded = false, onFold, onFocus, onStartRename, onEndRename }: PartRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const collision = useCollisions((c) => partCollision(part.id, c));
  const { select, setPartsVisible, setPartLocked, renamePart } = useStore.getState();
  const check = cachedCheck(part.mesh);
  const badge = check ? badgeText(check) : null;
  const loose = loosePieces(part).length;
  const hasRows = loose > 0 || (part.analyses?.length ?? 0) > 0 || (part.measurements?.length ?? 0) > 0;

  function onContextMenu(e: MouseEvent) {
    e.preventDefault();
    if (!useStore.getState().selection.includes(part.id)) select([part.id], "replace");
    useUi.getState().openContextMenu({ x: e.clientX, y: e.clientY, point: null, place: "tree" });
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      select([part.id], selectMode(e));
    } else if (isKeyFor("home.rename", e.nativeEvent)) {
      e.preventDefault();
      onStartRename();
    } else if (hasRows && e.key === (folded ? "ArrowRight" : "ArrowLeft")) {
      e.preventDefault();
      onFold?.();
    }
  }

  function endRename(name: string | null, refocus: boolean) {
    if (name !== null && name.trim() !== part.name) renamePart(part.id, name);
    onEndRename();
    // After Enter or Esc keep the keyboard user on the row; after a blur the focus has already moved on.
    if (refocus) requestAnimationFrame(() => rowRef.current?.focus());
  }

  const eye = !part.visible ? "hidden" : part.transparent ? "transparent" : "visible";
  const eyeTitle = {
    visible: t("Visible. Click to hide."),
    transparent: t("Visible, transparent. Click to hide."),
    hidden: t("Hidden. Click to show."),
  }[eye];
  const classes = ["ptree-row", "ptree-part", selected && "is-selected", !part.visible && "is-hidden", part.group && "in-group"];

  return (
    <div
      ref={rowRef}
      className={classes.filter(Boolean).join(" ")}
      role="treeitem"
      aria-level={part.group ? 3 : 2}
      aria-posinset={position}
      aria-setsize={count}
      aria-selected={selected}
      aria-expanded={hasRows ? !folded : repairing || undefined}
      tabIndex={tabbable ? 0 : -1}
      onFocus={onFocus}
      onClick={(e) => {
        closeAnalysisView();
        select([part.id], selectMode(e));
      }}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      {hasRows && onFold && (
        <button
          type="button"
          className="ptree-fold"
          tabIndex={-1}
          aria-label={folded ? t("Show the part's rows") : t("Fold the part's rows")}
          onClick={(e) => {
            e.stopPropagation();
            onFold();
          }}
          onDoubleClick={stop}
        >
          {folded ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        </button>
      )}
      <button
        type="button"
        className={`ptree-icon ptree-eye is-${eye}`}
        tabIndex={-1}
        aria-label={part.visible ? t("Hide part") : t("Show part")}
        title={eyeTitle}
        onClick={(e) => {
          e.stopPropagation();
          setPartsVisible([part.id], !part.visible);
        }}
        onDoubleClick={stop}
      >
        {part.visible ? <Eye size={14} /> : <EyeOff size={14} />}
      </button>
      <span className="ptree-swatch" style={{ background: part.color }} aria-hidden="true" />
      {lodText(part.lod) && (
        <span className="ptree-lod" title={t("Level of detail: how much of the part is drawn. The part itself is whole.")}>
          {lodText(part.lod)}
        </span>
      )}
      {editing ? (
        <RenameInput initial={part.name} onDone={endRename} />
      ) : (
        <span
          className="ptree-name"
          title={part.name}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onStartRename();
          }}
        >
          {part.name}
        </span>
      )}
      {collision && (
        <span
          className={`ptree-collision is-${collision}`}
          role="img"
          aria-label={t(COLLISION_TEXT[collision])}
          title={t(COLLISION_TEXT[collision])}
        >
          {collision === "clear" ? <CircleCheck size={13} aria-hidden="true" /> : <CircleX size={13} aria-hidden="true" />}
        </span>
      )}
      {loose > 0 && (
        <span className="ptree-loose" role="img" aria-label={looseText(loose)} title={looseText(loose)}>
          <Unlink size={13} aria-hidden="true" />
        </span>
      )}
      {badge && (
        <span
          className="ptree-badge"
          role="img"
          aria-label={badge}
          title={t("{badge}\nDouble-click to repair.", { badge })}
          onDoubleClick={(e) => {
            e.stopPropagation();
            enterRepair(part.id);
          }}
        >
          <TriangleAlert size={13} aria-hidden="true" />
        </span>
      )}
      <button
        type="button"
        className={`ptree-icon ptree-lock ${part.locked ? "is-locked" : "is-unlocked"}`}
        tabIndex={-1}
        aria-label={part.locked ? t("Unlock part") : t("Lock part")}
        aria-pressed={part.locked}
        title={part.locked ? t("Locked. Click to unlock.") : t("Click to lock.")}
        onClick={(e) => {
          e.stopPropagation();
          setPartLocked(part.id, !part.locked);
        }}
        onDoubleClick={stop}
      >
        {part.locked ? <Lock size={13} /> : <LockOpen size={13} />}
      </button>
    </div>
  );
}

const COLLISION_TEXT = {
  collide: msg("Collides with another part"),
  near: msg("Too close to another part"),
  clear: msg("No collision"),
} as const;

export interface RepairRowProps {
  /** The part in repair mode. */
  part: Part;
  tabbable: boolean;
  onFocus(): void;
}

/** "Part repair": the working copy of the part in repair mode, one level under that part until repair mode ends. */
export function RepairRow({ part, tabbable, onFocus }: RepairRowProps) {
  const selectPart = () => useStore.getState().select([part.id], "replace");

  // Like the part's own row, so the menu acts on the part being repaired.
  function onContextMenu(e: MouseEvent) {
    e.preventDefault();
    if (!useStore.getState().selection.includes(part.id)) selectPart();
    useUi.getState().openContextMenu({ x: e.clientX, y: e.clientY, point: null });
  }

  return (
    <div
      className="ptree-row ptree-repair"
      role="treeitem"
      aria-level={3}
      aria-posinset={1}
      aria-setsize={1}
      tabIndex={tabbable ? 0 : -1}
      title={t("Working copy of {part}", { part: part.name })}
      onFocus={onFocus}
      onClick={selectPart}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          selectPart();
        }
      }}
    >
      <Wrench size={13} className="ptree-repair-icon" aria-hidden="true" />
      <span className="ptree-name">{t("Part repair")}</span>
    </div>
  );
}

/** "Generate label": label generation's placed labels, one level under the part they go on. */
function LabelGroupRow({ tabbable, onFocus }: { tabbable: boolean; onFocus(): void }) {
  return (
    <div
      className="ptree-row ptree-measurement"
      role="treeitem"
      aria-level={3}
      tabIndex={tabbable ? 0 : -1}
      title={t("The labels placed on this part, not yet applied.")}
      onFocus={onFocus}
      onClick={() => selectLabel(null)}
    >
      <Tag size={13} className="ptree-repair-icon" aria-hidden="true" />
      <span className="ptree-name">{t("Generate label")}</span>
    </div>
  );
}

const LABEL_ICONS: Record<PlacedLabel["kind"], LucideIcon> = { text: Type, image: Image, list: ListOrdered, tag: Tags };

/** A placed label by its caption: a click selects it in the view and shows its options; the cross deletes it. */
function LabelRow({ label, selected, tabbable, onFocus }: { label: PlacedLabel; selected: boolean; tabbable: boolean; onFocus(): void }) {
  const Icon = LABEL_ICONS[label.kind];
  const caption = label.kind === "image" ? (label.picture?.name ?? t(KIND_LABELS.image)) : shapeText(label).split("\n")[0] || t(KIND_LABELS[label.kind]);
  return (
    <div
      className={`ptree-row ptree-measurement ptree-label-row${selected ? " is-selected" : ""}`}
      role="treeitem"
      aria-level={4}
      aria-selected={selected}
      tabIndex={tabbable ? 0 : -1}
      title={`${t(KIND_LABELS[label.kind])}: ${caption}`}
      onFocus={onFocus}
      onClick={() => selectLabel(label.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectLabel(label.id);
        } else if (isKeyFor("context.delete", e.nativeEvent)) {
          e.preventDefault();
          e.stopPropagation();
          removeLabel(label.id);
        }
      }}
    >
      <Icon size={13} className="ptree-repair-icon" aria-hidden="true" />
      <span className="ptree-name">{caption}</span>
      <button
        type="button"
        className="ptree-icon ptree-measure-delete"
        tabIndex={-1}
        aria-label={t("Delete label {caption}", { caption })}
        title={t("Delete this label.")}
        onClick={(e) => {
          e.stopPropagation();
          removeLabel(label.id);
        }}
      >
        <X size={13} />
      </button>
    </div>
  );
}

const looseText = (n: number) => (n === 1 ? t("1 loose piece") : t("{n} loose pieces", { n }));

/** "Loose pieces": the pieces that came loose in the part's repairs, one level under it, with their count. */
export function LooseGroupRow({ part, tabbable, onFocus }: { part: Part; tabbable: boolean; onFocus(): void }) {
  const count = loosePieces(part).length;
  return (
    <div
      className="ptree-row ptree-measurement ptree-loose-row"
      role="treeitem"
      aria-level={3}
      tabIndex={tabbable ? 0 : -1}
      title={t("Pieces of {part} that came loose in a repair. Pick one to see it.", { part: part.name })}
      onFocus={onFocus}
      onClick={() => useStore.getState().select([part.id], "replace")}
    >
      <Unlink size={13} className="ptree-repair-icon" aria-hidden="true" />
      <span className="ptree-name">{t("Loose pieces")}</span>
      <span className="ptree-count" aria-label={looseText(count)}>
        {count}
      </span>
    </div>
  );
}

export interface LooseRowProps {
  part: Part;
  piece: LoosePiece;
  /** Its place in the part's list. */
  index: number;
  /** The piece is on show in the view. */
  selected: boolean;
  tabbable: boolean;
  onFocus(): void;
}

/** One loose piece by its size: a click zooms to it and colours it, another goes back; a right-click has the rest. */
export function LooseRow({ part, piece, index, selected, tabbable, onFocus }: LooseRowProps) {
  const text = pieceText(piece, part.matrix);
  const show = () => toggleLoose(part.id, index);
  return (
    <div
      className={`ptree-row ptree-measurement ptree-label-row ptree-loose-row${selected ? " is-selected" : ""}`}
      role="treeitem"
      aria-level={4}
      aria-selected={selected}
      tabIndex={tabbable ? 0 : -1}
      title={(selected ? t("{text}. Click to go back.", { text }) : t("{text}. Click to see the piece.", { text }))}
      onFocus={onFocus}
      onClick={show}
      onContextMenu={(e) => {
        e.preventDefault();
        useUi.getState().openContextMenu({ x: e.clientX, y: e.clientY, point: null, place: "loose", loose: { partId: part.id, index } });
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          show();
        } else if (isKeyFor("context.delete", e.nativeEvent)) {
          // Not Delete part: the row is what has the focus.
          e.preventDefault();
          e.stopPropagation();
          if (!keptWhileShown()) dismissLoose(part.id, index);
        }
      }}
    >
      <Unlink size={13} className="ptree-repair-icon" aria-hidden="true" />
      <span className="ptree-name">{text}</span>
    </div>
  );
}

/** "Part analysis": the analyses of a part, one level under it. */
function AnalysisGroupRow({ part, tabbable, onFocus }: { part: Part; tabbable: boolean; onFocus(): void }) {
  return (
    <div
      className="ptree-row ptree-measurement"
      role="treeitem"
      aria-level={3}
      tabIndex={tabbable ? 0 : -1}
      title={t("The analyses of {part}. Pick one to see its results.", { part: part.name })}
      onFocus={onFocus}
      onClick={() => useStore.getState().select([part.id], "replace")}
    >
      <ChartArea size={13} className="ptree-repair-icon" aria-hidden="true" />
      <span className="ptree-name">{t("Part analysis")}</span>
    </div>
  );
}

const ANALYSIS_ICONS: Record<AnalysisKind, LucideIcon> = {
  standard: ClipboardList,
  gravity: Crosshair,
  shadow: SunDim,
  support: Construction,
  skin: ArrowDownToDot,
  wall: RulerDimensionLine,
  compare: Diff,
  removability: ArrowUpFromLine,
};

/** One analysis of a part: a click shows its results and colours; the cross takes it off the part as one undo step. */
function AnalysisRow({ part, analysis, selected, tabbable, onFocus }: { part: Part; analysis: PartAnalysis; selected: boolean; tabbable: boolean; onFocus(): void }) {
  const Icon = ANALYSIS_ICONS[analysis.kind];
  const label = t(ANALYSIS_LABELS[analysis.kind]);
  const show = () => showAnalysis(part.id, analysis.id);
  return (
    <div
      className={`ptree-row ptree-measurement ptree-label-row${selected ? " is-selected" : ""}`}
      role="treeitem"
      aria-level={4}
      aria-selected={selected}
      tabIndex={tabbable ? 0 : -1}
      title={t("{label} of {part}. Click to see the results.", { label, part: part.name })}
      onFocus={onFocus}
      onClick={show}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          show();
        } else if (isKeyFor("context.delete", e.nativeEvent)) {
          e.preventDefault();
          e.stopPropagation();
          deleteAnalysis(part.id, analysis.id);
        }
      }}
    >
      <Icon size={13} className="ptree-repair-icon" aria-hidden="true" />
      <span className="ptree-name">{label}</span>
      <button
        type="button"
        className="ptree-icon ptree-measure-delete"
        tabIndex={-1}
        aria-label={t("Delete {label}", { label })}
        title={t("Delete this analysis.")}
        onClick={(e) => {
          e.stopPropagation();
          deleteAnalysis(part.id, analysis.id);
        }}
        onDoubleClick={stop}
      >
        <X size={13} />
      </button>
    </div>
  );
}

export interface MeasurementRowProps {
  part: Part;
  measurement: Measurement;
  /** 1-based place among the part's measurements. */
  number: number;
  tabbable: boolean;
  onFocus(): void;
}

/**
 * "Measurement": one of a part's measurements, one level under the part. A click picks it (and its part); a
 * double-click opens Measure, which shows it; the cross deletes it as one undo step.
 */
export function MeasurementRow({ part, measurement, number, tabbable, onFocus }: MeasurementRowProps) {
  const selected = useMeasure((m) => m.session?.selected === measurement.id);
  const label = t(toolById(measurement.tool)?.label ?? msg("Measurement"));
  const pick = () => {
    useStore.getState().select([part.id], "replace");
    if (isMeasureOpen()) selectMeasurement(measurement.id);
  };
  return (
    <div
      className={`ptree-row ptree-measurement${selected ? " is-selected" : ""}`}
      role="treeitem"
      aria-level={3}
      aria-selected={selected}
      tabIndex={tabbable ? 0 : -1}
      title={t("{label} on {part}. Double-click to show it in Measure.", { label, part: part.name })}
      onFocus={onFocus}
      onClick={pick}
      onDoubleClick={() => {
        openMeasure();
        if (isMeasureOpen()) selectMeasurement(measurement.id);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pick();
        } else if (isKeyFor("context.delete", e.nativeEvent)) {
          e.preventDefault();
          e.stopPropagation();
          deleteMeasurement(measurement.id);
        }
      }}
    >
      <Ruler size={13} className="ptree-repair-icon" aria-hidden="true" />
      <span className="ptree-name">
        {t("Measurement {number}: {label}", { number, label })}
      </span>
      <button
        type="button"
        className="ptree-icon ptree-measure-delete"
        tabIndex={-1}
        aria-label={t("Delete measurement {number}", { number })}
        title={t("Delete this measurement.")}
        onClick={(e) => {
          e.stopPropagation();
          deleteMeasurement(measurement.id);
        }}
        onDoubleClick={stop}
      >
        <X size={13} />
      </button>
    </div>
  );
}

interface RenameInputProps {
  initial: string;
  /** `name` is null when the edit was cancelled. */
  onDone(name: string | null, refocus: boolean): void;
}

function RenameInput({ initial, onDone }: RenameInputProps) {
  const ref = useRef<HTMLInputElement>(null);
  // Enter or Esc unmounts the input, which can also fire blur; only the first ending counts.
  const done = useRef(false);
  const [value, setValue] = useState(initial);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  function finish(name: string | null, refocus: boolean) {
    if (done.current) return;
    done.current = true;
    onDone(name, refocus);
  }

  return (
    <input
      ref={ref}
      className="ptree-rename"
      aria-label={t("Part name")}
      spellCheck={false}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        // Typing must not reach the app shortcuts (Del, Ctrl+Z, F, A...).
        e.stopPropagation();
        if (e.key === "Enter") finish(value, true);
        else if (e.key === "Escape") finish(null, true);
      }}
      onBlur={() => finish(value, false)}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
    />
  );
}
