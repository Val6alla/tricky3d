// The help pages (src/help/en, one file each) in the order the window lists them, with the commands each one covers.
// A command is its id, or a pattern with one * at an end; an exact id wins over NO_PAGE, and that over a pattern. Kept apart from the texts, so
// the ? buttons and the ribbon's right-click menu do not load them.
import type { Dialog, PanelTool } from "../ui";

export interface Topic {
  /** The page's file name in src/help/en, without .md. */
  id: string;
  commands: readonly string[];
}

/** A command that stands in every tab's Edit or Zoom to group. */
const inEveryTab = (...names: string[]) => names.map((n) => `*.${n}`);

export const TOPICS: readonly Topic[] = [
  { id: "first-steps", commands: ["file.new", "file.add-test-cube", "view.find-command", "file.settings", "settings.platform-size", "arrange.platform-size"] },
  {
    id: "moving-in-the-view",
    commands: [...inEveryTab("zoom-*"), "view.front", "view.back", "view.left", "view.right", "view.top", "view.bottom", "view.iso", "view.perspective", "view.orthographic", "context.centre-view"],
  },
  { id: "showing-parts", commands: ["view.*", ...inEveryTab("hide-*"), "context.toggle-transparent", "analyze.information", "file.screenshot-save"] },
  { id: "selecting-parts", commands: inEveryTab("select-all", "deselect-all", "invert-selection", "select-by-property") },
  { id: "move-rotate-scale", commands: [...inEveryTab("move", "rotate", "scale", "convert-units-*", "mirror"), "modify.shear", "manipulate.shear"] },
  {
    id: "placing-parts",
    commands: ["arrange.align-*", "arrange.match-*", "arrange.min-box", "arrange.face-down", "arrange.lay-flat-auto", "arrange.front-left", "arrange.centre-on-platform", "arrange.place-on-platform", ...inEveryTab("orient")],
  },
  { id: "repair", commands: ["*.repair", "home.run-repair-script", "context.batch-repair", "repair.script", "repair.edit-scripts", "repair.apply", "repair.close", "repair.damage-warnings", "repair.problem-counts"] },
  { id: "repair-by-hand", commands: ["repair.*", "repair-ctx.*"] },
  { id: "loose-pieces", commands: ["loose.show", "loose.repair", "loose.remove", "loose.dismiss"] },
  { id: "bridge-a-gap", commands: ["repair-ctx.bridge-gap", "repair-ctx.grow-band", "repair-ctx.offset-holes", "modify.offset-holes"] },
  { id: "clean-jagged-seams", commands: ["repair.clean-seams", "repair-ctx.clean-seams"] },
  {
    id: "changing-the-mesh",
    commands: [
      "modify.manipulate-mesh", "modify.reduce-triangles", "modify.smooth", "modify.refine", "modify.remesh", "modify.z-compensation", "modify.extrude", "modify.offset-surface", "manipulate.*",
      "repair.reduce", "repair.refine", "repair.smooth", "repair.z-comp", "repair.remesh", "repair.offset", "repair.extrude",
      "repair-ctx.reduce", "repair-ctx.refine", "repair-ctx.smooth", "repair-ctx.z-compensation", "repair-ctx.remesh", "repair-ctx.offset", "repair-ctx.extrude",
    ],
  },
  { id: "plane-cut", commands: ["modify.cut"] },
  { id: "pins-and-grooves", commands: [] },
  { id: "free-cut", commands: ["modify.stencil-cut"] },
  { id: "boolean", commands: ["*.boolean", "boolean.*"] },
  { id: "merge-and-split", commands: ["modify.split-shells", "modify.extract-shells", "modify.merge-parts", "modify.invert-part", "modify.invert-negative", "repair.shell-list", "repair.extract-shells", "repair-ctx.extract-shells"] },
  { id: "hollow", commands: ["modify.hollow-tool", "modify.hollow", "home.generate-shell"] },
  { id: "perforate", commands: ["modify.perforation"] },
  { id: "base-plate", commands: ["*.base-plate"] },
  { id: "labels", commands: ["*.label-*", "label.*"] },
  { id: "measuring", commands: ["*.measure", "measure.*", "analyze.wall-thickness"] },
  { id: "analysis", commands: ["home.analysis-*", "analyze.*", "analysis.*", "*.collisions", "*.interlock", "*.lift-out", "*.platform-statistics"] },
  { id: "copies", commands: [...inEveryTab("duplicate-*", "copy-count", "fill-platform", "copies-grid"), "context.duplicate"] },
  { id: "packing", commands: ["*.pack-*", "arrange.auto-arrange", "*.packing-settings"] },
  { id: "platforms", commands: ["arrange.platforms", "arrange.no-build-zones", "*.no-build-zone", "view.show-no-build"] },
  { id: "level-of-detail", commands: ["view.lod-*"] },
  { id: "colours-and-pictures", commands: ["*.display-colour", "*.random-colours", "view.show-textures"] },
  { id: "projects", commands: ["file.open", "file.save", "file.save-as", "file.recent", "file.autosave-*"] },
  { id: "import-and-export", commands: ["file.import*", "*.add-part", "*.export", "file.export-*", "file.batch-export", "file.formats"] },
  { id: "part-library", commands: ["*.library", "*.part-library", "library.*"] },
  { id: "printing-a-kit", commands: ["*.group-parts", "*.rename-group", "*.ungroup", "*.rename-pattern", "arrange.rename-template"] },
  { id: "shortcuts", commands: ["view.shortcuts"] },
];

/** Commands that say all there is to say in their name and hint. Their Help for this command shows the hint. */
export const NO_PAGE: readonly string[] = ["*.save", "*.undo", "*.redo", "*.copy", "*.paste", "*.remove", "*.rename", "context.delete", "file.exit", "file.about", "help.contents"];

/** How well `pattern` names `id`: 0 not at all, more for more of the id spelled out. */
function fit(pattern: string, id: string): number {
  if (pattern === id) return id.length + 1;
  const [head, ...rest] = pattern.split("*");
  if (rest.length === 0) return 0;
  const tail = rest[rest.length - 1];
  const middle = rest.length > 1 ? rest[0] : "";
  if (!id.startsWith(head) || !id.endsWith(tail) || id.length < head.length + middle.length + tail.length) return 0;
  if (middle && !id.slice(head.length, id.length - tail.length || undefined).includes(middle)) return 0;
  return head.length + middle.length + tail.length;
}

const best = (patterns: readonly string[], id: string) => patterns.reduce((most, p) => Math.max(most, fit(p, id)), 0);

/** The page of a command; null when it needs none, or none covers it (topics.test.ts allows only NO_PAGE). */
export function topicOf(id: string): string | null {
  const exact = TOPICS.find((t) => t.commands.includes(id));
  if (exact) return exact.id;
  if (best(NO_PAGE, id) > 0) return null;
  let most = 0;
  let found: string | null = null;
  for (const t of TOPICS) {
    const here = best(t.commands, id);
    if (here > most) [most, found] = [here, t.id];
  }
  return found;
}

const DIALOG_TOPICS: Partial<Record<Exclude<Dialog, null>["kind"], string>> = {
  platform: "first-steps",
  "rename-pattern": "printing-a-kit",
  group: "printing-a-kit",
  plates: "platforms",
  zone: "platforms",
  report: "analysis",
  layers: "analysis",
  "platform-stats": "analysis",
  "analysis-settings": "analysis",
  "interlock-result": "analysis",
  perforation: "perforate",
  "base-plate": "base-plate",
  "select-by-property": "selecting-parts",
  "display-colour": "colours-and-pictures",
  formats: "import-and-export",
  "place-on-import": "import-and-export",
  "import-objects": "import-and-export",
  "scale-on-import": "import-and-export",
  "import-options": "import-and-export",
  "export-options": "import-and-export",
  "export-many": "printing-a-kit",
  "generate-shell": "hollow",
  duplicate: "copies",
  "min-box": "placing-parts",
  orient: "placing-parts",
  pack: "packing",
  "packing-settings": "packing",
  mirror: "move-rotate-scale",
  shear: "move-rotate-scale",
  "split-many": "merge-and-split",
  "repair-choose-part": "repair",
  "repair-apply": "repair",
  "repair-script-picker": "repair",
  "repair-script-settings": "repair",
  "repair-seams": "clean-jagged-seams",
};

/** The page of a tool's window, or null for one without a ? (Rename, About…). */
export function dialogTopic(dialog: Dialog): string | null {
  if (!dialog) return null;
  if (dialog.kind === "settings") return dialog.tab === "shortcuts" ? "shortcuts" : "first-steps";
  return DIALOG_TOPICS[dialog.kind] ?? null;
}

export type PanelMode = "modify" | "hollow" | "repair" | "boolean" | "library" | "label" | "tool" | "measure" | "analysis" | "collisions";

/** The page of the tool in the right panel. */
export function panelTopic(mode: PanelMode, tool: PanelTool | null, bridging: boolean): string {
  switch (mode) {
    case "tool":
      return tool === "cut" ? "plane-cut" : tool === "free-cut" ? "free-cut" : "move-rotate-scale";
    case "repair":
      return bridging ? "bridge-a-gap" : "repair";
    case "modify":
      return "changing-the-mesh";
    case "library":
      return "part-library";
    case "label":
      return "labels";
    case "measure":
      return "measuring";
    case "collisions":
      return "analysis";
    default:
      return mode;
  }
}
