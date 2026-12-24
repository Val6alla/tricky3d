// The right-click menus, top to bottom, as the reference orders them, with tricky3D's own entries after its entries.
// Every row is a command from src/features.ts, so a menu, the ribbon and a shortcut can never do different things.
import type { LucideIcon } from "lucide-react";
import { AlignStartVertical, Blocks, ChartArea, CopyPlus, FileOutput, Move3d, Network, Ruler, SquareDashedMousePointer, Tag, Wrench, Boxes, Layers } from "lucide-react";
import { FEATURES, childrenOf, featureById, type Feature } from "../features";
import type { ContextMenuState } from "../ui";
import { sectioned, type MenuEntry } from "./entries";

/** A row: "-" for a separator, a command's id, a command under another name here, a Soon line, or a submenu. */
type Row = "-" | string | [id: string, label: string] | { soon: string; icon: LucideIcon } | { menu: string; icon: LucideIcon; rows: Row[] };

function command(id: string): Feature {
  const f = featureById(id);
  if (!f) throw new Error(`right-click menu: unknown command ${id}`);
  return f;
}

function build(rows: Row[], path: string): MenuEntry[] {
  return rows.map((row): MenuEntry => {
    if (row === "-") return "-";
    if (typeof row === "string") return command(row);
    if (Array.isArray(row)) return { ...command(row[0]), label: row[1] };
    const label = "soon" in row ? row.soon : row.menu;
    const base = { id: `${path}/${label}`, tab: "context", group: path, label, icon: row.icon } as const;
    if ("soon" in row) return { ...base, status: "soon" };
    return { ...base, status: "ready", submenu: () => build(row.rows, base.id) };
  });
}

const EXPORT: Row = ["file.export-menu", "Export part"];
const DUPLICATE: Row = {
  menu: "Duplicate",
  icon: CopyPlus,
  rows: ["home.duplicate-count", "home.duplicate-fill", "home.duplicate-grid", "-", "context.duplicate"],
};
const LOOK: Row[] = ["view.level-of-detail", "view.highlight-triangles", "view.show-textures"];
const TRANSFORM: Row[] = ["home.move", "home.rotate", "home.scale"];
const VISIBILITY: Row[] = ["view.show-selected", "context.hide-selected", "context.toggle-transparent", "context.hide-unselected"];

const PREPARE: Row = {
  menu: "Prepare",
  icon: Wrench,
  rows: [
    ["quick.slice", "Slice selected parts"],
    "arrange.cage",
    ["home.run-repair-script", "Run repair script…"],
    ["home.run-support-script", "Run support script…"],
    "context.repair",
    ["modify.z-compensation", "Z-compensation"],
    ["modify.tessellation", "Retessellate model"],
    ["home.generate-supports", "Generate support"],
    "modify.base-plate",
    "-",
    "context.batch-repair",
  ],
};

const ANALYZE: Row = {
  menu: "Analyze",
  icon: ChartArea,
  rows: [
    ["analyze.measure", "New measurement"],
    ["analyze.compare", "Compare two meshes"],
    {
      menu: "New analysis",
      icon: ChartArea,
      rows: [
        ["analyze.overhangs", "Up-/Downskins"],
        "analyze.wall-thickness-map",
        "analyze.support-volume",
        "analyze.footprint",
        "analyze.centre-of-mass",
        "analyze.standard",
      ],
    },
    "-",
    "analyze.layer-area",
    "analyze.report",
    "analyze.platform-statistics",
    "analyze.information",
    "analyze.wall-thickness",
  ],
};

const MODIFY: Row = {
  menu: "Modify",
  icon: Boxes,
  rows: [
    "modify.stencil-cut",
    ["modify.boolean", "Boolean operations"],
    "modify.split-shells",
    ["modify.extract-shells", "Manual shell extraction"],
    "modify.merge-parts",
    ["modify.invert-part", "Invert part"],
    "modify.mirror",
    "modify.convert-units",
    "modify.remove-add-ons",
    "modify.surface-pattern",
    "modify.manipulate-mesh",
    ["modify.texture-colour", "Texture and colour mesh"],
    {
      menu: "Generate label",
      icon: Tag,
      rows: [
        ["modify.label-text", "New text label"],
        ["modify.label-image", "New image label"],
        ["modify.label-tags", "New tag label"],
        ["modify.label-list", "New labelling list"],
      ],
    },
    "modify.hollow",
    "modify.lattice-commander",
    "modify.lattice-assistant",
    "modify.perforation",
    { soon: "New structure", icon: Network },
    "-",
    "modify.cut",
    "modify.hollow-tool",
    "modify.shear",
    "modify.invert-negative",
  ],
};

const ARRANGE: Row = {
  menu: "Arrange",
  icon: Move3d,
  rows: [
    "context.packing-settings",
    "arrange.auto-arrange",
    "arrange.min-box",
    ["arrange.orient", "Orient part"],
    "arrange.platform-to-part",
    "-",
    ["arrange.align", "Align"],
    "arrange.place-on-platform",
    "arrange.centre-on-platform",
  ],
};

const SUBMENUS: Row[] = [PREPARE, ANALYZE, MODIFY, ARRANGE];

const PART_IN_VIEW: Row[] = [
  "home.group-parts", "context.delete",
  "-", "context.copy", "context.paste",
  "-", EXPORT, DUPLICATE,
  "-", "context.rename", "home.copy-to-workspace", "home.no-build-zone",
  "-", "context.centre-view", ...LOOK,
  "-", ...TRANSFORM,
  "-", ...VISIBILITY,
  "-", ...SUBMENUS,
];

const NEW_GROUP: Row = { soon: "Create new group", icon: SquareDashedMousePointer };

const PART_IN_TREE: Row[] = [
  "home.group-parts",
  "-", "context.copy", "context.paste",
  "-", "home.add-part", "context.delete",
  "-", EXPORT, DUPLICATE,
  "-", "context.rename", "context.rename-pattern", "home.display-colour", "home.random-colours", "context.ungroup", "home.no-build-zone",
  "-", ["view.zoom-selected", "Zoom to selected parts"], ...LOOK,
  "-", ...TRANSFORM,
  "-", ...VISIBILITY,
  "-", ...SUBMENUS,
];

const EMPTY_SPACE: Row[] = [
  "home.add-part", "home.part-library", "analyze.platform-statistics",
  "-", "context.paste",
  "-", "home.select-all", { soon: "Platform based selection", icon: SquareDashedMousePointer }, "home.deselect-all", "home.invert-selection", "home.select-by-property",
  "-", "view.show-all", "view.hide-all", "view.invert-visibility", "view.hide-unselected",
  "-",
  {
    menu: "Arrange",
    icon: Blocks,
    rows: ["arrange.pack-box", "arrange.pack-2d", "arrange.pack-3d", "arrange.pack-monte-carlo", "arrange.pack-gravity", "arrange.pack-true-shape-2d", "arrange.pack-true-shape-3d", "arrange.auto-arrange", "arrange.platforms", "arrange.no-build-zones"],
  },
  { menu: "Analyze", icon: ChartArea, rows: ["analyze.collisions", "analyze.interlock", ["analyze.lift-out", "Z-removability check…"]] },
];

const PARTS_HEADING: Row[] = [
  "home.group-parts", "home.add-part", { soon: "Export platform", icon: FileOutput },
  "-", { soon: "Show part numbers", icon: Tag }, { soon: "Renumber parts", icon: Ruler }, "home.random-colours",
  "-", "home.select-all", "home.deselect-all", "home.invert-selection",
  "-", "view.show-all", "view.hide-all", "view.invert-visibility",
];

/** A group's row in the tree: its parts are selected. */
const GROUP_ROW: Row[] = [
  "context.rename-group", "context.ungroup",
  "-", "context.copy", "context.delete",
  "-", EXPORT, DUPLICATE,
  "-", "context.rename-pattern", "home.display-colour", "home.random-colours",
  "-", ...LOOK,
  "-", ...TRANSFORM,
  "-", ...VISIBILITY,
  "-", ...SUBMENUS,
];

const LOOSE_PIECE: Row[] = ["loose.show", "loose.repair", "-", "loose.remove", "loose.dismiss"];

const SLICES_HEADING: Row[] = [
  NEW_GROUP, { soon: "Open slice file", icon: Layers }, { soon: "Calculate build time statistics", icon: ChartArea },
  { soon: "Calculate current layer time", icon: ChartArea }, { soon: "Manage standard properties", icon: AlignStartVertical },
];

export type ContextPlace = NonNullable<ContextMenuState["place"]>;

/** Each menu's name (for screen readers and Find a command) and rows. The repair menu is the "repair-context" tab. */
export const CONTEXT_MENUS: Record<ContextPlace | "repair", { label: string; entries(): MenuEntry[] }> = {
  part: { label: "Part", entries: () => build(PART_IN_VIEW, "part") },
  tree: { label: "Part in the tree", entries: () => build(PART_IN_TREE, "tree") },
  space: { label: "Empty space", entries: () => build(EMPTY_SPACE, "space") },
  parts: { label: "Parts heading", entries: () => build(PARTS_HEADING, "parts") },
  slices: { label: "Slices heading", entries: () => build(SLICES_HEADING, "slices") },
  group: { label: "Group in the tree", entries: () => build(GROUP_ROW, "group") },
  loose: { label: "Loose piece", entries: () => build(LOOSE_PIECE, "loose") },
  repair: { label: "Part repair", entries: () => sectioned(FEATURES.filter((f) => f.tab === "repair-context" && !f.parent)) },
};

/** The rows a menu row or button opens: built by itself, or the commands that name it as their menu. */
export function rowsUnder(f: Feature): MenuEntry[] {
  return f.submenu ? f.submenu() : sectioned(childrenOf(f.id));
}
