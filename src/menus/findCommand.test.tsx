import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Nothing here reaches Rust, the system's dialogs or the view: a call that would just never answers.
vi.mock("../viewport/api", () => ({ viewport: new Proxy({}, { get: (_, name) => (name === "snapshot" ? () => null : () => () => {}) }), registerViewport: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), isTauri: () => true, invoke: () => new Promise(() => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: () => new Promise(() => {}), open: () => new Promise(() => {}) }));
vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });

import { FEATURES, NEEDS_PART, NEEDS_PARTS, effectiveStatus, featureById, missingFor, type Feature } from "../features";
import { FindCommandDialog, runFound } from "../dialogs/FindCommandDialog";
import { useStore } from "../store";
import { useUi } from "../ui";
import { findCommands } from "./places";

const feature = (id: string): Feature => {
  const f = featureById(id);
  if (!f) throw new Error(`no feature ${id}`);
  return f;
};
const store = () => useStore.getState();

beforeEach(() => {
  store().newProject();
  store().addTestCube();
  store().addTestCube();
  store().clearSelection();
  useUi.setState({ toasts: [], dialog: null, panelTool: null });
});

describe("what a command still needs", () => {
  it("is a selected part, or two, until they are selected", () => {
    expect(missingFor(feature("modify.hollow-tool"))).toBe(NEEDS_PART);
    expect(missingFor(feature("modify.boolean"))).toBe(NEEDS_PARTS);
    store().select([store().parts[0].id]);
    expect(missingFor(feature("modify.hollow-tool"))).toBeNull();
    expect(missingFor(feature("modify.boolean"))).toBe(NEEDS_PARTS);
    store().select(store().parts.map((p) => p.id));
    expect(missingFor(feature("modify.boolean"))).toBeNull();
    expect(missingFor(feature("file.import"))).toBeNull();
  });

  it("is the mode, for a command that only works in one", () => {
    expect(missingFor(feature("boolean.ok"))).toBe("Open Boolean operations first");
    expect(missingFor(feature("repair.apply"))).toBe("Open repair mode first");
    // These open repair mode on the selected part themselves.
    expect(missingFor(feature("repair.shell-list"))).toBe(NEEDS_PART);
  });

  it("is known for every command that refuses without a selection, and for no other", async () => {
    const wrong: string[] = [];
    for (const f of FEATURES) {
      if (!f.run || effectiveStatus(f) !== "ready" || missingFor(f)?.startsWith("Open ")) continue;
      store().clearSelection();
      useUi.setState({ toasts: [], dialog: null, panelTool: null });
      f.run();
      await Promise.resolve();
      const said = useUi.getState().toasts.map((t) => t.message).join(" ");
      const refused = /^Select (a|the|at least)/.test(said);
      if (refused && !missingFor(f)) wrong.push(`${f.id} says "${said}"`);
    }
    expect(wrong).toEqual([]);
  });
});

describe("the Find a command window", () => {
  it("greys a command that needs a part and says so beside it", () => {
    const html = renderToStaticMarkup(<FindCommandDialog onClose={() => {}} start="hollow" />);
    const row = html.split('role="option"').find((r) => r.includes(">Hollow<"));
    expect(row).toContain("is-blocked");
    expect(row).toContain("Select a part first");
  });

  it("stays open when such a command is run anyway, closes for one that runs, and leaves the selection alone", () => {
    const close = vi.fn();
    const hollow = findCommands("hollow", false).find((f) => f.feature.label === "Hollow")!.feature;
    runFound(hollow, close);
    expect(close).not.toHaveBeenCalled();
    expect(useUi.getState().toasts.map((t) => t.message)).toEqual(["Hollow: select a part first."]);
    store().select([store().parts[1].id]);
    const before = store().selection;
    runFound(feature("file.settings"), close);
    expect(close).toHaveBeenCalledOnce();
    expect(store().selection).toBe(before);
  });
});
