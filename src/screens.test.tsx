// Opens every ribbon tab, menu, panel and window in a made-up language that puts ⟦ ⟧ around each text and makes it 40%
// longer. What is left outside the marks is a text that a translation cannot reach.
import React from "react";
import { prerenderToNodeStream } from "react-dom/static";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("./viewport/api", () => ({ viewport: { hoverPlace: vi.fn(), partsHoles: vi.fn(() => []) }, registerViewport: vi.fn() }));
// A static rendering has no document to put a menu in: it is drawn where it stands.
vi.mock("react-dom", async (original) => ({ ...(await original<object>()), createPortal: (node: ReactNode) => node }));

// @ts-expect-error The script has no types.
import { collect } from "../scripts/locales.mjs";
import { AnalysisBusy } from "./analysis/AnalysisBusy";
import { useCollisions } from "./analysis/collisions";
import { useAnalysis } from "./analysis/session";
import { ArrangeBusy } from "./arrange/ArrangeBusy";
import { useArrange } from "./arrange/session";
import { DEFAULT_SETTINGS as BOOLEAN_SETTINGS, useBoolean } from "./boolean/store";
import { DialogHost } from "./dialogs/DialogHost";
import { FEATURES, contextualTabs, hintOf, labelOf, ribbonTabs, tooltipFor } from "./features";
import { DEFAULT_OPTIONS as HOLLOW_OPTIONS, useHollow } from "./hollow/session";
import { RightPanel } from "./layout/RightPanel";
import { Sidebar } from "./layout/Sidebar";
import { StatusBar } from "./layout/StatusBar";
import { DEFAULT_NUMBERS, BUNDLED_FONT, type PlacedLabel } from "./label/types";
import { useLabel } from "./label/store";
import { useLibrary } from "./library/store";
import { emptySession, useMeasure } from "./measure/store";
import { TOOLS } from "./measure/tools";
import { makeBox, translation } from "./mesh";
import { contextPlaces, ribbonPlaces, shownPath } from "./menus/places";
import { ModifyBusy } from "./modify/ModifyBusy";
import { useModify } from "./modify/session";
import { useRepair } from "./repair/store";
import { Ribbon } from "./ribbon/Ribbon";
import { useStore, type Part } from "./store";
import { LANGUAGES, showTexts, t, type Entry } from "./texts";
import { useUi, type Dialog, type PanelTool } from "./ui";

/** Texts of the test data, which Rust would send: they are in the made-up language too, so that they must pass t(). */
const FROM_RUST = ["rust label", "rust hint", "rust message", "rust warning", "rust choice"];

/** Words that are the same in every language: units, file types, keys, names and what a project file holds. */
const SAME = new RegExp(
  [
    "tricky3D", "mm[²³]?", "cm[²³]?", "µm", "pt", "px", "MB", "GB", "dpi", "OK", "STL", "3MF", "OBJ", "PLY", "AMF", "OFF", "VRML", "X3D", "3DS", "GTS", "BINVOX", "ASCII", "GLB", "GLTF", "STEP", "IGES", "CSV", "PDF", "PNG", "JPG", "JPEG", "SVG", "QR",
    "Ctrl", "Shift", "Alt", "Esc", "Del", "Delete", "Enter", "Tab", "Space", "Home", "End", "Page Up", "Page Down", "Up", "Down", "Left", "Right", "PgUp", "PgDn", "F\\d+", "Backspace",
    "XY", "XZ", "YZ", "Untitled", "Platform 1", "Noto Sans", "MIT", "Apache", "SHA", "GitHub", "Manifold", "three\\.js", "Rust", "React", "Tauri", "Windows", "macOS", "Linux",
    "\\.?(stl|3mf|obj|ply|amf|off|wrl|x3d|3ds|gts|zae|dae|gltf|glb|step|stp|iges|igs|sab|sat|x_t|x_b|json|csv|png|pdf|html|ttf|otf|svg)\\b",
    "#[0-9a-f]{6}", "https?://\\S+", "[a-z]+\\.(com|org|io|dev)\\S*",
    "English", "Language",
  ].map((w) => (/^\\|^\[|^#|https/.test(w) ? w : `\\b${w}(?![A-Za-z])`)).join("|"),
  "g",
);

const pseudo = (text: string) => `⟦${text}${"·".repeat(Math.ceil(text.length * 0.4))}⟧`;

function madeUp(): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  for (const key of (collect() as Map<string, unknown>).keys()) entries.set(key, pseudo(key.replace(/ \[\[[^\]]*\]\]$/, "")));
  for (const text of FROM_RUST) entries.set(text, pseudo(text));
  return entries;
}

const plain = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** What stands outside the marks and holds a word. */
function unmarked(text: string): string[] {
  let rest = text;
  for (let before = ""; before !== rest; ) {
    before = rest;
    rest = rest.replace(/⟦[^⟦⟧]*⟧/g, "\u0001");
  }
  return rest
    .split("\u0001")
    .map((s) => s.trim())
    // Settings lists each language by its own name.
    .filter((s) => /[A-Za-z]{2,}/.test(s.replace(SAME, "")) && !LANGUAGES.some((l) => l.name === s));
}

/** The texts and tooltips of some HTML that a translation cannot reach. */
function leftOut(html: string): string[] {
  const attributes = [...html.matchAll(/ (?:title|aria-label|placeholder|alt|label|aria-valuetext)="([^"]*)"/g)].map((m) => plain(m[1]));
  const text = html.replace(/<!--.*?-->/g, "").replace(/<(style|script|svg|kbd|code)\b.*?<\/\1>/gs, "").replace(/<\/?(?:b|strong|em|i|a|kbd|code)\b[^>]*>/g, "").replace(/<[^>]*>/g, "\u0002");
  return [...new Set([...attributes, ...text.split("\u0002").map(plain)].flatMap(unmarked))];
}

async function draw(node: ReactNode): Promise<string> {
  const { prelude } = await prerenderToNodeStream(node);
  let html = "";
  for await (const chunk of prelude as unknown as AsyncIterable<Uint8Array | string>) html += chunk;
  return html;
}

const mesh = makeBox([20, 20, 20]);
const part = (n: number, more: Partial<Part> = {}): Part => ({ id: `p${n}`, name: `#${n}`, mesh, matrix: translation(40 * n, 40, 10), visible: true, transparent: false, locked: false, color: "#a9b1bc", ...more });
const feature = (kind: string) => ({ kind, point: [0, 0, 0] }) as never;
const parts = [
  part(1, { measurements: TOOLS.map((tool) => ({ id: tool.id, tool: tool.id, features: tool.needs.map((need) => feature(need)), axes: [true, true, true], diameter: false })) }),
  part(2, { visible: false }),
  part(3, { group: "§", locked: true }),
];
const label = (kind: PlacedLabel["kind"]): PlacedLabel => ({
  id: kind, kind, caption: "#", font: BUNDLED_FONT, fontSize: 24, height: 10, width: 20, keepAspect: true, depth: 0.5, build: "add", thickness: 2,
  point: [0, 0, 0], normal: [0, 0, 1], angle: 0, tagDirection: null, threshold: 0.5, picture: null, list: DEFAULT_NUMBERS, fitting: false, sizeAuto: false, depthAuto: false, partThickness: null,
} as PlacedLabel);
const params = [
  { id: "a", label: "rust label", kind: "float", unit: "mm", decimals: 2, min: 0, default: 1 },
  { id: "b", label: "rust label", kind: "bool", default: true },
  { id: "c", label: "rust label", kind: "choice", default: "x", choices: [{ value: "x", label: "rust choice" }] },
];
const ACTIONS = ["close_holes_advanced", "fix_flipped", "stitch", "detect_self_intersections", "wrap", "remove_degenerate"];
/** A message that Rust sent: the window translates it when it arrives. */
const arrived = (text: string) => pseudo(text);
const catalog = {
  actions: ACTIONS.map((id) => ({ id, label: "rust label", implemented: true, inScripts: true, needsSelection: false, hint: "rust hint", params })),
  scripts: [{ id: "builtin.x", name: "rust label", builtIn: true, actions: ACTIONS.map((type) => ({ type, enabled: true, params: {} })) }],
};
const status = { edges: 18, triangles: 12, vertices: 8, shells: 1, borderEdges: 3, nonManifoldEdges: 2, invertedTriangles: 2, holes: 1, degenerateTriangles: 1, closed: false, oriented: false, volume: 8000, area: 2400 };
const repairSession = {
  partId: "p1", partName: "#1", initialMesh: mesh, mesh, selection: new Uint8Array(12), selectedCount: 2, past: [], future: [], status, highlights: null,
  intersecting: null, shape: null, hiddenTriangles: null,
  lastRun: [{ action: "stitch", label: "rust label", message: arrived("rust message"), warnings: [arrived("rust warning")], resolved: [arrived("rust warning")], changed: true, millis: 1500 }],
};
const item = (id: string, category: string, input = "none") => ({
  id, label: "rust label", category, description: "rust hint", soon: null, input,
  params: [
    { key: "a", label: "rust label", help: "rust hint", when: null, kind: "number", unit: "mm", default: 1, min: 0, max: 10, integer: false },
    { key: "b", label: "rust label", help: "rust hint", when: null, kind: "choice", default: "x", options: [{ value: "x", label: "rust choice" }] },
  ],
});

const CLOSED = () => {
  useStore.setState({ parts, selection: ["p1"], hideSoon: false } as never);
  useUi.setState({ dialog: null, help: null, panelTool: null, hoverHint: null, tasks: [], viewTool: null } as never);
  useRepair.setState({ session: null, busy: null, editTool: null, catalog: catalog as never, ownScripts: [], editingScriptId: "builtin.x" } as never);
  useBoolean.setState({ session: null, busy: null } as never);
  useMeasure.setState({ session: null } as never);
  useLabel.setState({ session: null, question: null } as never);
  useLibrary.setState({ session: null, busy: null, catalog: [item("box", "primitive"), item("math", "math")] } as never);
  useHollow.setState({ session: null } as never);
  useModify.setState({ session: null, busy: null } as never);
  useCollisions.setState({ open: false } as never);
  useAnalysis.setState({ busy: null, shown: null } as never);
};

const realSnapshot = React.useSyncExternalStore;
const inEnglish: string[] = [];

/** Draws `node` over the state `set` makes, and gives what stays English in it. */
async function look(node: ReactNode, set: () => void = () => {}): Promise<string[]> {
  CLOSED();
  set();
  const html = await draw(node);
  if (!html.includes("⟦")) inEnglish.push("nothing was drawn");
  return leftOut(html);
}

const open = (dialog: Dialog) => () => useUi.setState({ dialog } as never);
const resolve = () => {};
const EXPORT = { type: "stl", stl: "binary", separate: true } as never;

const DIALOGS: Exclude<Dialog, null>[] = [
  { kind: "platform" }, { kind: "rename", partId: "p1" }, { kind: "group" }, { kind: "group", rename: "§" }, { kind: "rename-pattern" }, { kind: "report" }, { kind: "plates" }, { kind: "zone" },
  { kind: "layers" }, { kind: "perforation" }, { kind: "base-plate" }, { kind: "select-by-property" }, { kind: "display-colour" }, { kind: "settings" }, { kind: "settings", tab: "shortcuts" },
  { kind: "about" }, { kind: "formats" }, { kind: "find-command" }, { kind: "platform-stats" }, { kind: "generate-shell" },
  { kind: "duplicate", mode: "in-place" as never }, { kind: "duplicate", mode: "fill" as never }, { kind: "duplicate", mode: "grid" as never },
  { kind: "min-box" }, { kind: "orient", partId: "p1" },
  ...(["bounding-box", "scanline2d", "scanline3d", "monte-carlo", "true-shape-2d"] as const).map((method) => ({ kind: "pack", method }) as const),
  { kind: "packing-settings", ids: ["p1", "p2"] },
  ...(["support", "skin", "wall", "compare", "removability"] as const).map((analysis) => ({ kind: "analysis-settings", analysis, partId: "p1", otherId: "p2" }) as const),
  { kind: "mirror" }, { kind: "shear" }, { kind: "interlock-result", rounds: [["#1"], ["#2"]], trapped: ["#3"] }, { kind: "interlock-result", rounds: [["#1"], ["#2"]], trapped: [] },
  { kind: "place-on-import", fileName: "#", resolve }, { kind: "import-objects", fileName: "#", count: 3, resolve }, { kind: "scale-on-import", fileName: "#", size: 0.1, resolve },
  { kind: "split-many", count: 300, partName: "#1", resolve }, { kind: "split-many", count: 300, partName: null, resolve },
  { kind: "export-options", count: 2, shells: 4, options: EXPORT, resolve }, { kind: "import-options" }, { kind: "export-many", parts, options: EXPORT, resolve },
  { kind: "repair-choose-part", ids: ["p1", "p2"] }, { kind: "repair-apply" }, { kind: "repair-script-picker" }, { kind: "repair-seams" }, { kind: "repair-script-settings", scriptId: null },
];
const IN_REPAIR = ["repair-apply", "repair-script-picker", "repair-seams"];

describe("a made-up language marks every text", () => {
  beforeAll(() => {
    // Static rendering reads each store's first state; here it reads the state of the moment.
    React.useSyncExternalStore = ((_: unknown, now: () => unknown) => now()) as never;
    showTexts("de", madeUp());
  });
  afterAll(() => {
    React.useSyncExternalStore = realSnapshot;
    showTexts("en", new Map());
  });

  it("in every command's name, hint and place", () => {
    const names = [...ribbonPlaces(), ...contextPlaces()].flatMap(({ feature: f, path }) => [labelOf(f), hintOf(f) ?? "", tooltipFor(f), ...shownPath(path)]);
    expect([...new Set(names.flatMap(unmarked))]).toEqual([]);
    expect(FEATURES.length).toBeGreaterThan(100);
  });

  it("in the ribbon's tabs", async () => {
    const found: Record<string, string[]> = {};
    for (const tab of [...ribbonTabs(false), ...contextualTabs()]) found[tab.id] = await look(<Ribbon />, () => useUi.setState({ ribbonTab: tab.id }));
    expect(Object.entries(found).filter(([, texts]) => texts.length > 0)).toEqual([]);
  });

  it.each(DIALOGS.map((dialog) => [Object.values(dialog).filter((v) => typeof v === "string").join(" "), dialog] as const))("in the window %s", async (_, dialog) => {
    const found = await look(<DialogHost />, () => {
      if (IN_REPAIR.includes(dialog.kind)) useRepair.setState({ session: repairSession } as never);
      if (dialog.kind === "generate-shell") useStore.setState({ selection: ["p1", "p3"] });
      open(dialog)();
    });
    expect(found).toEqual([]);
  });

  const tools: PanelTool[] = ["translate", "rotate", "scale", "cut", "free-cut"];
  const modify = { target: { kind: "part", partId: "p1" }, base: mesh, preview: { key: "", label: "rust label", mesh, origin: null, message: arrived("rust message"), warnings: [arrived("rust warning")], before: 12, after: 10 }, showOriginal: false };
  const PANELS: [string, () => void][] = [
    ["nothing open", () => {}],
    ["no part selected", () => useStore.setState({ selection: [] })],
    ["nothing on the platform", () => useStore.setState({ parts: [], selection: [] })],
    ...tools.map((tool): [string, () => void] => [tool, () => useUi.setState({ panelTool: tool })]),
    ...(["status", "actions", "scripts", "shells", "view"] as const).map((panelTab): [string, () => void] => [`repair ${panelTab}`, () => useRepair.setState({ session: repairSession, panelTab } as never)]),
    ...(["move-nodes", "cut", "bridge"] as const).map((editTool): [string, () => void] => [`repair tool ${editTool}`, () => useRepair.setState({ session: repairSession, editTool, panelTab: "actions" } as never)]),
    ["boolean", () => useBoolean.setState({ session: { main: ["p1"], tool: ["p2"], selected: "p1", log: [{ kind: "info", text: arrived("rust message") }], result: null }, settings: BOOLEAN_SETTINGS } as never)],
    ...(["primitive", "math"] as const).map((category): [string, () => void] => [
      `library ${category}`,
      () => useLibrary.setState({ session: { category, primitive: category === "math" ? "math" : "box", name: "#", nameEdited: false, values: { a: "1", b: "x" }, triangles: 12 } } as never),
    ]),
    ...(["measurements", "tools", "options"] as const).map((panelTab): [string, () => void] => [`measure ${panelTab}`, () => useMeasure.setState({ session: { ...emptySession(), panelTab, selected: TOOLS[0].id } })]),
    ...(["text", "image", "list", "tag"] as const).map((kind): [string, () => void] => [
      `label ${kind}`,
      () => useLabel.setState({ session: { partId: "p1", labels: [label(kind)], selected: kind, tool: "select", kind, past: [], future: [] } } as never),
    ]),
    ["hollow", () => useHollow.setState({ session: { partId: "p1", source: { mesh, matrix: [] }, base: mesh, preview: null, computing: null, failed: null, holes: [], selected: null, applying: null }, options: { ...HOLLOW_OPTIONS, plugs: true } } as never)],
    ...(["reduce", "smooth", "refine", "remesh", "zcomp", "extrude", "offset", "holes"] as const).map((tab): [string, () => void] => [`manipulate ${tab}`, () => useModify.setState({ session: { ...modify, tab } } as never)]),
    ...(["settings", "tolerance"] as const).map((tab): [string, () => void] => [
      `collisions ${tab}`,
      () => useCollisions.setState({ open: true, tab, result: { pairs: [{ a: "p1", b: "p2", kind: "collide", distance: 0 }, { a: "p1", b: "p3", kind: "near", distance: 0.5 }], checked: ["p1"], drawing: null } } as never),
    ]),
  ];
  it.each(PANELS)("in the panels: %s", async (_, set) => {
    expect(await look(<><Sidebar /><RightPanel /><StatusBar /></>, set)).toEqual([]);
  });

  it("in the boxes of runs in progress", async () => {
    const run = { job: 1, label: "rust label", fraction: 0.5, stage: "rust message", cancelling: false };
    expect(
      await look(<><ArrangeBusy /><AnalysisBusy /><ModifyBusy /><StatusBar /></>, () => {
        useArrange.setState({ busy: run } as never);
        useAnalysis.setState({ busy: run } as never);
        useModify.setState({ busy: run } as never);
        useUi.setState({ tasks: [{ id: 1, label: "rust label", progress: null }] } as never);
      }),
    ).toEqual([]);
    useArrange.setState({ busy: null } as never);
  });

  it("and draws something in each", () => expect(inEnglish).toEqual([]));

  it("t() leaves a text it does not know as it is", () => expect(t("§§")).toBe("§§"));
});
