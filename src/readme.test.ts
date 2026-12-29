import { expect, it, vi } from "vitest";

vi.mock("./viewport/api", () => ({ viewport: {}, registerViewport: vi.fn() }));

import readme from "../README.md?raw";
import { FEATURES, shortcutOf } from "./features";

it("the README's shortcuts are the app's", () => {
  const table = readme.slice(readme.indexOf("### Shortcuts")).split(/\r?\n#/)[0];
  const rows = [...table.matchAll(/^\| ((?:Ctrl\+|Shift\+)*\w+) \| (.+) \|\r?$/gm)].filter(([, key]) => key !== "Shortcut");
  expect(rows.length).toBeGreaterThan(20);
  for (const [, key, label] of rows) {
    expect(FEATURES.some((f) => f.status === "ready" && shortcutOf(f) === key && f.label === label), `${key}: ${label}`).toBe(true);
  }
  for (const [, key] of readme.matchAll(/\((Ctrl\+[\w+]+)[,)]/g)) expect(FEATURES.some((f) => shortcutOf(f) === key && f.status === "ready"), key).toBe(true);
});
