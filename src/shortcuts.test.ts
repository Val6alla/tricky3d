import { describe, expect, it, vi } from "vitest";

vi.mock("./viewport/api", () => ({ viewport: {}, registerViewport: vi.fn() }));

import { FEATURES, blockedReason, featureById } from "./features";
import { CLOSE_REPAIR_FIRST } from "./repair/session";
import { SHORTCUTS, allKeys, commandFor, defaultKeys, isFixed, keyText, readKey, readOverrides, shortcutById, shortcutText, takenBy, withKeys, type KeyPress, type Overrides } from "./shortcuts";

const press = (key: string, code = "", mods: Partial<KeyPress> = {}): KeyPress => ({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });
const ctrl = { ctrlKey: true };
const cmd = { metaKey: true };

/** Commands src/keyboard.ts runs itself. */
const DIRECT = /^(escape|finish-outline|zoom-in|zoom-out|next-view|previous-view|gizmo\.|move\.|rotate\.)/;

describe("the table of shortcuts", () => {
  it("names every command once, and each is one the app has", () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    for (const s of SHORTCUTS) {
      expect(featureById(s.id) !== undefined || DIRECT.test(s.id), s.id).toBe(true);
      expect(s.name !== undefined || featureById(s.id) !== undefined, s.id).toBe(true);
    }
    for (const f of FEATURES) if (f.keys) expect(shortcutById(f.keys), f.id).toBeDefined();
  });

  it("gives no key to two commands where both work, on Windows and Linux or on a Mac", () => {
    for (const isMac of [false, true]) {
      for (const s of SHORTCUTS) for (const key of defaultKeys(s, isMac)) expect([s.id, key, takenBy({}, s.id, key, isMac)?.id]).toEqual([s.id, key, undefined]);
    }
  });

  it("has only defaults that could be set by hand and are stored as such", () => {
    for (const isMac of [false, true]) {
      for (const s of SHORTCUTS) {
        if (isFixed(s)) continue;
        // Its own first key put on a command elsewhere comes back from the store.
        const other = s.id === "file.save" ? "file.open" : "file.save";
        const stored = JSON.stringify({ [other]: [defaultKeys(s, isMac)[0]] });
        expect([s.id, readOverrides(stored, isMac)[other]]).toEqual([s.id, [defaultKeys(s, isMac)[0]]]);
      }
    }
  });

  it("says a command works in the 3D view only where repair mode blocks it", () => {
    const repairing = { session: {}, busy: null } as never;
    for (const s of SHORTCUTS) {
      const f = featureById(s.id);
      if (!f || s.where === "repair") continue;
      const blocked = blockedReason({ ...f, needs: undefined, unavailable: undefined }, repairing) === CLOSE_REPAIR_FIRST;
      if (blocked) expect(s.where, s.id).toBe("view");
    }
  });

  it("shows the keys as each system names them", () => {
    expect(shortcutText("file.save", {}, false)).toBe("Ctrl+S");
    expect(shortcutText("file.save", {}, true)).toBe("Cmd+S");
    expect(shortcutText("modify.redo", {}, false)).toBe("Ctrl+Y");
    expect(shortcutText("modify.redo", {}, true)).toBe("Cmd+Shift+Z");
    // Cmd+Q, Cmd+H and Cmd+M belong to macOS: these are Control there too.
    for (const [id, text] of [["arrange.min-box", "Ctrl+Q"], ["view.hide-selected", "Ctrl+H"], ["view.show-textures", "Ctrl+M"]]) {
      expect([shortcutText(id, {}, false), shortcutText(id, {}, true)]).toEqual([text, text]);
    }
    expect(keyText("shift+ ")).toBe("Shift+Space");
  });
});

describe("changing a key", () => {
  const all = (o: Overrides, isMac = false) => Object.fromEntries(allKeys(o, isMac));

  it("moves a key that is taken, and gives it back when the new owner is reset", () => {
    expect(takenBy({}, "home.scale", "mod+k", false)?.id).toBe("analyze.collisions");
    const moved = withKeys({}, "home.scale", ["mod+k"], false);
    // The loser keeps its default, which waits: only the change itself is stored.
    expect(moved).toEqual({ "home.scale": ["mod+k"] });
    expect(all(moved)["analyze.collisions"]).toEqual([]);
    expect(commandFor(press("k", "KeyK", ctrl), false, false, moved)).toBe("home.scale");
    expect(commandFor(press("S", "KeyS", { ...ctrl, shiftKey: true }), false, false, moved)).toBeNull();
    // Taken back by its first owner: nothing is left to store for it.
    expect(withKeys(moved, "analyze.collisions", ["mod+k"], false)).toEqual({ "home.scale": [] });
  });

  it("lets one key do one thing in the 3D view and another in repair", () => {
    expect(takenBy({}, "home.zoom-selected", "f", false)).toBeNull();
    const o = withKeys({}, "repair.select-surface", ["w"], false);
    expect(o).toEqual({ "repair.select-surface": ["w"] });
    expect(commandFor(press("w", "KeyW"), false, false, o)).toBe("gizmo.combined");
    expect(commandFor(press("w", "KeyW"), false, true, o)).toBe("repair.select-surface");
    // A command of both is taken in both.
    expect(takenBy({}, "repair.select-surface", "q", false)?.id).toBe("zoom-in");
  });

  it("can leave a command without a key", () => {
    const o = withKeys({}, "file.new", [], false);
    expect(o).toEqual({ "file.new": [] });
    expect(shortcutText("file.new", o, false)).toBeUndefined();
    expect(commandFor(press("n", "KeyN", ctrl), false, false, o)).toBeNull();
  });

  it("goes by the place of a letter on a Cyrillic or Greek layout", () => {
    expect(readKey(press("я", "KeyZ", ctrl), false)).toEqual({ key: "mod+z" });
    expect(readKey(press("Ψ", "KeyC", { shiftKey: true }), false)).toEqual({ key: "shift+c" });
    expect(commandFor(press("л", "KeyK", ctrl), false, false, withKeys({}, "home.scale", ["mod+k"], false))).toBe("home.scale");
  });

  it("takes signs with or without Shift, as layouts differ", () => {
    expect(readKey(press("+", "Equal", { shiftKey: true }), false)).toEqual({ key: "+" });
    expect(readKey(press("?", "Slash", { shiftKey: true }), false)).toEqual({ key: "?" });
  });

  it("refuses what cannot work, with the reason", () => {
    const why = (e: KeyPress, isMac: boolean) => {
      const read = readKey(e, isMac);
      return read && "refused" in read ? read.refused : read;
    };
    expect(why(press("Shift", "ShiftLeft", { shiftKey: true }), false)).toBeNull();
    expect(why(press("Escape"), false)).toContain("Esc always cancels");
    expect(why(press("q", "KeyQ", { ...ctrl, altKey: true }), false)).toContain("AltGr");
    expect(why(press("F4", "F4", { altKey: true }), false)).toBe("Alt+F4 belongs to the system.");
    expect(why(press("e", "KeyE", cmd), false)).toContain("Windows key");
    for (const [key, code] of [["q", "KeyQ"], ["h", "KeyH"], ["m", "KeyM"], ["Tab", "Tab"]]) expect(why(press(key, code, cmd), true)).toContain("belongs to macOS");
    expect(why(press("Dead", "Quote"), false)).toBe("This key cannot be used.");
    // Control with the same letters is free on a Mac, and so are the webview's own keys.
    expect(readKey(press("q", "KeyQ", ctrl), true)).toEqual({ key: "ctrl+q" });
    expect(readKey(press("F5"), false)).toEqual({ key: "f5" });
    expect(readKey(press("p", "KeyP", ctrl), false)).toEqual({ key: "mod+p" });
  });
});

describe("the stored changes", () => {
  it("are read when the app starts, and written when a key changes", async () => {
    const stored = new Map([["tricky3d.shortcuts", '{"file.save":["mod+j"]}']]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) });
    vi.resetModules();
    const fresh = await import("./shortcuts");
    expect(fresh.useShortcuts.getState().overrides).toEqual({ "file.save": ["mod+j"] });
    fresh.setOverrides({ "file.new": [] });
    expect(stored.get("tricky3d.shortcuts")).toBe('{"file.new":[]}');
    vi.unstubAllGlobals();
  });

  it("ignore what is broken, not allowed, unknown or the default anyway", () => {
    for (const raw of [null, "", "{", "[]", "7", '"x"']) expect(readOverrides(raw, false)).toEqual({});
    const raw = JSON.stringify({
      "file.save": ["mod+j"],
      "file.open": "mod+l",
      "file.new": ["mod+escape"],
      "file.export": ["Mod+E"],
      "modify.undo": ["mod+z"],
      "home.move": [3],
      "gone.command": ["g"],
      escape: ["j"],
      "home.scale": [],
      // The first of two that claim one key keeps it.
      "home.rename": ["mod+j"],
      constructor: ["u"],
    });
    expect(readOverrides(raw, false)).toEqual({ "file.save": ["mod+j"], "home.scale": [] });
  });
});
