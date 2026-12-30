import { Fragment, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type WheelEvent } from "react";
import { ChevronDown, CircleHelp } from "lucide-react";
import {
  activate,
  blockedReason,
  effectiveStatus,
  hasSubmenu,
  helpFor,
  hoverHintFor,
  ribbonTabs,
  shownTab,
  tooltipFor,
  type Feature,
  type RibbonTab,
  type TabId,
} from "../features";
import { refreshRecent } from "../io/recent";
import { submenuEntries, type MenuEntry } from "../menus/entries";
import { Menu } from "../menus/Menu";
import { shownAnalysis, useAnalysis } from "../analysis/session";
import { useBoolean } from "../boolean/store";
import { useLibrary } from "../library/store";
import { useMeasure } from "../measure/store";
import { useLabel } from "../label/store";
import { useModify } from "../modify/session";
import { useRepair } from "../repair/store";
import { useShortcuts } from "../shortcuts";
import { useStore } from "../store";
import { useUi } from "../ui";
import { TabMenu } from "./TabMenu";
import { collapsedGroups, groupsFor, type RibbonGroup } from "./layout";
import "./ribbon.css";
import { mid, t } from "../texts";

const cx = (...names: (string | false)[]) => names.filter(Boolean).join(" ");

/**
 * The tab row and the active tab's group strip, rendered entirely from the feature registry. The selected tab lives
 * in the UI store (ribbonTab), so repair mode and Boolean operations can open their contextual tabs and go back to the
 * previous one.
 */
export function Ribbon() {
  const selected = useUi((s) => s.ribbonTab);
  const repairing = useRepair((r) => r.session !== null);
  const booleanOpen = useBoolean((b) => b.session !== null);
  const libraryOpen = useLibrary((l) => l.session !== null);
  const measureOpen = useMeasure((m) => m.session !== null);
  const hideSoon = useStore((s) => s.hideSoon);
  const labelOpen = useLabel((l) => l.session !== null);
  // The tooltips show the keys.
  useShortcuts((s) => s.overrides);
  const shown = useAnalysis((a) => a.shown);
  const analysisOpen = useStore((s) => shownAnalysis(shown, s.parts) !== null);
  const manipulating = useModify((m) => m.session?.target.kind === "part");
  const tabs = ribbonTabs(repairing, booleanOpen, libraryOpen, measureOpen, labelOpen, analysisOpen, manipulating);
  const tab = shownTab(selected, tabs);
  const groups = useMemo(() => groupsFor(tab, hideSoon), [tab, hideSoon]);
  const { stripRef, collapsed } = useCollapsedGroups(groups);

  return (
    <header className="ribbon">
      <div className="rb-tabbar">
        {/* Recent files' submenu shows the list as Rust has it now. */}
        <TabMenu tab="file" label={t("File")} strong onOpen={() => void refreshRecent()} />
        <span className="rb-tabbar-sep" aria-hidden />
        <TabList tabs={tabs.filter((t) => !t.contextual)} tab={tab} />
        <TabMenu tab="view" label={t("View")} />
        <TabList tabs={tabs.filter((t) => t.contextual)} tab={tab} label={t("Open tool")} />
        <span className="rb-tabbar-end" />
        <TabMenu tab="settings" label={t("Settings")} />
        <TabMenu tab="help" label={t("Help")} />
      </div>
      <div
        key={tab}
        ref={stripRef}
        id="rb-panel"
        className="rb-strip"
        role="tabpanel"
        aria-labelledby={`rb-tab-${tab}`}
        onWheel={scrollSideways}
      >
        {groups.map((g) =>
          collapsed.has(g.name) ? (
            <section key={g.name} className="rb-group is-collapsed" aria-label={t(g.name)}>
              <RibbonButton f={g.button} entries={g.entries} />
            </section>
          ) : (
            <section key={g.name} className="rb-group" aria-label={t(g.name)}>
              <div className="rb-group-body">
                {g.columns.map((column) => (
                  <div key={column[0].id} className="rb-col">
                    {column.map((f) => (f.dropdown ? <SplitButton key={f.id} f={f} /> : <RibbonButton key={f.id} f={f} />))}
                  </div>
                ))}
              </div>
              <GroupCaption group={g} />
            </section>
          ),
        )}
      </div>
    </header>
  );
}

/** The line under a group: its name, a button that opens the Edit menu, or nothing under a lone button of that name. */
function GroupCaption({ group }: { group: RibbonGroup }) {
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const { caption, entries, name } = group;
  if (!caption) {
    return (
      <div className="rb-group-label" aria-hidden>
        {entries.length === 1 && entries[0].label === name ? "" : t(name)}
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        className={cx("rb-group-label", "rb-group-menu", menuAt !== null && "is-open")}
        aria-haspopup="menu"
        aria-expanded={menuAt !== null}
        title={tooltipFor(caption)}
        onClick={(e) => setMenuAt(menuAt ? null : e.currentTarget)}
      >
        {t(name)}
        <ChevronDown size={11} aria-hidden />
      </button>
      {menuAt && <Menu entries={submenuEntries(caption.id)} anchor={{ el: menuAt }} label={t(name)} onClose={() => setMenuAt(null)} />}
    </>
  );
}

const selectTab = (id: TabId) => useUi.getState().setRibbonTab(id);

/** The tab buttons, `tab` selected. A contextual tab comes after a separator, tinted and with its icon. */
export function TabList({ tabs, tab, label = t("Ribbon") }: { tabs: readonly RibbonTab[]; tab: TabId; label?: string }) {
  // Arrow keys move between tabs, as in any tab list.
  function onTabKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    if (tabs.length === 0) return;
    const i = tabs.findIndex((t) => t.id === tab);
    const next = tabs[(i + step + tabs.length) % tabs.length].id;
    selectTab(next);
    document.getElementById(`rb-tab-${next}`)?.focus();
  }

  if (tabs.length === 0) return null;
  return (
    <div className="rb-tablist" role="tablist" aria-label={label} onKeyDown={onTabKey}>
      {tabs.map(({ id, label, contextual, icon: Icon }) => (
        <Fragment key={id}>
          {contextual && <span className="rb-tabbar-sep" aria-hidden />}
          <button
            id={`rb-tab-${id}`}
            type="button"
            role="tab"
            className={cx("rb-tab", contextual === true && "is-contextual", tab === id && "is-selected")}
            aria-selected={tab === id}
            aria-controls="rb-panel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => selectTab(id)}
          >
            {Icon && <Icon className="rb-tab-icon" size={13} strokeWidth={2} aria-hidden />}
            {t(label)}
          </button>
        </Fragment>
      ))}
    </div>
  );
}

interface Widths {
  groups: RibbonGroup[];
  expanded?: number[];
  collapsed?: number[];
}

/**
 * Which groups to show collapsed so the strip fits the window, like an Office ribbon. Each group
 * list is measured twice, all expanded and then all collapsed; both passes happen in layout
 * effects, before the browser paints, so they never show. Resizing only redoes the arithmetic.
 */
function useCollapsedGroups(groups: RibbonGroup[]) {
  const stripRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<Widths>({ groups });
  const [room, setRoom] = useState(Infinity);
  const widths: Widths = measured.groups === groups ? measured : { groups };

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip || (widths.expanded && widths.collapsed)) return;
    const sizes = Array.from(strip.children, (el) => el.getBoundingClientRect().width);
    setMeasured(widths.expanded ? { ...widths, collapsed: sizes } : { ...widths, expanded: sizes });
  });

  useLayoutEffect(() => {
    const measure = () => {
      const strip = stripRef.current;
      if (!strip) return;
      const style = getComputedStyle(strip);
      setRoom(strip.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  let collapsed: Set<string>;
  if (!widths.expanded) collapsed = new Set();
  else if (!widths.collapsed) collapsed = new Set(groups.map((g) => g.name));
  else collapsed = collapsedGroups(groups, widths.expanded, widths.collapsed, room);
  return { stripRef, collapsed };
}

/** A plain mouse wheel scrolls the group strip sideways when it is wider than the window. */
function scrollSideways(e: WheelEvent<HTMLDivElement>) {
  const strip = e.currentTarget;
  // Wheel events from an open dropdown bubble here through the React tree; leave those alone.
  if (!(e.target instanceof Node) || !strip.contains(e.target)) return;
  if (e.deltaX === 0 && strip.scrollWidth > strip.clientWidth) strip.scrollLeft += e.deltaY;
}

type Point = { x: number; y: number };

/** The right-click menu of a ribbon button. */
function HelpMenu({ f, at, onClose }: { f: Feature; at: Point; onClose(): void }) {
  const row: MenuEntry = { id: "ribbon/help", tab: "help", group: t("Help"), label: t("Help for this command"), icon: CircleHelp, status: "ready", run: () => helpFor(f) };
  return <Menu entries={[row]} anchor={at} label={t(f.label)} onClose={onClose} />;
}

/** A name that needs more than the usual width: a long one, or in another language one with a long word. */
function needsRoom(label: string): boolean {
  const shown = t(label);
  return shown.length > 20 || (shown !== label && /\S{13}/.test(shown));
}

/**
 * `entries` turns the button into a dropdown of those entries (a collapsed group); menus get their children. A
 * blocked button (blockedReason) shows greyed out with the reason in its tooltip, and a click only shows the reason.
 */
export function RibbonButton({ f, entries }: { f: Feature; entries?: MenuEntry[] }) {
  const active = useStore((s) => f.isActive?.(s) ?? false);
  const repairActive = useRepair((r) => f.repairActive?.(r) ?? false);
  const booleanActive = useBoolean((b) => f.booleanActive?.(b) ?? false);
  const viewActive = useUi((u) => f.viewTool !== undefined && u.viewTool === f.viewTool);
  const measureActive = useMeasure((m) => f.measureActive?.(m) ?? false);
  const labelActive = useLabel((l) => f.labelActive?.(l) ?? false);
  const booleanOpen = useBoolean((b) => b.session !== null);
  // Ribbon buttons never act on a triangle under the cursor; that is the repair context menu's.
  const blocked = useRepair((r) => blockedReason(f, r, null, booleanOpen));
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const [helpAt, setHelpAt] = useState<Point | null>(null);
  const soon = effectiveStatus(f) === "soon";
  const submenu = entries !== undefined || hasSubmenu(f);
  const large = f.size === "large";
  const toggle =
    f.isActive !== undefined || f.repairActive !== undefined || f.booleanActive !== undefined || f.viewTool !== undefined || f.measureActive !== undefined || f.labelActive !== undefined;
  const pressed = active || repairActive || booleanActive || viewActive || measureActive || labelActive;
  const Icon = f.icon;

  return (
    <>
      <button
        type="button"
        className={cx(
          "rb-btn",
          large ? "rb-large" : "rb-small",
          large && needsRoom(f.label) && "is-wide",
          soon && "is-soon",
          blocked !== null && "is-disabled",
          pressed && "is-active",
          menuAt !== null && "is-open",
        )}
        aria-label={t(f.label)}
        aria-pressed={toggle ? pressed : undefined}
        aria-disabled={blocked !== null ? true : undefined}
        aria-haspopup={submenu ? "menu" : undefined}
        aria-expanded={submenu ? menuAt !== null : undefined}
        title={tooltipFor(f, blocked)}
        onClick={(e) => {
          if (menuAt) {
            setMenuAt(null);
            return;
          }
          // Runs a button, and toasts for any Soon or blocked one.
          activate(f);
          if (submenu) setMenuAt(e.currentTarget);
        }}
        onContextMenu={(e) => entries === undefined && setHelpAt({ x: e.clientX, y: e.clientY })}
        onMouseEnter={() => useUi.getState().setHoverHint(hoverHintFor(f, blocked))}
        onMouseLeave={() => useUi.getState().setHoverHint(null)}
      >
        <Icon className="rb-icon" size={large ? 22 : 16} strokeWidth={1.75} aria-hidden />
        <span className="rb-label">
          {t(f.label)}
          {submenu && <ChevronDown className="rb-chevron" size={12} aria-hidden />}
        </span>
        {soon && <span className="soon-pill rb-pill">{t("Soon")}</span>}
      </button>
      {menuAt && <Menu entries={entries ?? submenuEntries(f.id)} anchor={{ el: menuAt }} label={t(f.label)} onClose={() => setMenuAt(null)} />}
      {helpAt && <HelpMenu f={f} at={helpAt} onClose={() => setHelpAt(null)} />}
    </>
  );
}

/**
 * A button with an arrow beside it (Undo, Redo): the button runs, and the arrow opens the rows `f.dropdown` builds at
 * that moment. A blocked button is greyed out as RibbonButton's are; the arrow still opens, so its list can say why.
 */
export function SplitButton({ f }: { f: Feature }) {
  const booleanOpen = useBoolean((b) => b.session !== null);
  const blocked = useRepair((r) => blockedReason(f, r, null, booleanOpen));
  const [menu, setMenu] = useState<{ at: HTMLElement; rows: MenuEntry[] } | null>(null);
  const [helpAt, setHelpAt] = useState<Point | null>(null);
  const Icon = f.icon;
  const hover = (hint: string | null) => useUi.getState().setHoverHint(hint);

  return (
    <div className={cx("rb-split", f.size === "large" ? "rb-split-large" : "rb-split-small")}>
      <button
        type="button"
        className={cx("rb-btn", f.size === "large" ? "rb-large" : "rb-small", "rb-split-main", blocked !== null && "is-disabled")}
        aria-label={t(f.label)}
        aria-disabled={blocked !== null ? true : undefined}
        title={tooltipFor(f, blocked)}
        onClick={() => activate(f)}
        onContextMenu={(e) => setHelpAt({ x: e.clientX, y: e.clientY })}
        onMouseEnter={() => hover(hoverHintFor(f, blocked))}
        onMouseLeave={() => hover(null)}
      >
        <Icon className="rb-icon" size={f.size === "large" ? 22 : 16} strokeWidth={1.75} aria-hidden />
        <span className="rb-label">{t(f.label)}</span>
      </button>
      <button
        type="button"
        className={cx("rb-btn", "rb-split-arrow", menu !== null && "is-open")}
        aria-label={t("{label} several steps", { label: t(f.label) })}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        title={t("{label} several steps", { label: t(f.label) })}
        onClick={(e) => setMenu(menu ? null : { at: e.currentTarget, rows: f.dropdown?.() ?? [] })}
        onMouseEnter={() => hover(t("Pick how far to {label}.", { label: mid(t(f.label)) }))}
        onMouseLeave={() => hover(null)}
      >
        <ChevronDown size={12} aria-hidden />
      </button>
      {menu && <Menu entries={menu.rows} anchor={{ el: menu.at }} label={t(f.label)} onClose={() => setMenu(null)} />}
      {helpAt && <HelpMenu f={f} at={helpAt} onClose={() => setHelpAt(null)} />}
    </div>
  );
}
