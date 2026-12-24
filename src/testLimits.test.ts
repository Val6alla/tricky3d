import { describe, expect, it } from "vitest";
import { wallClock } from "./testLimits";

/** The source of every test, to see that none holds a wall-clock limit of its own. */
const tests = import.meta.glob("./**/*.test.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("wall-clock limits", () => {
  it("are five times as long on CI, and as given on a desk PC", () => {
    expect(wallClock(2000, "true")).toBe(10_000);
    expect(wallClock(2000, undefined)).toBe(2000);
    expect(wallClock(2000, "")).toBe(2000);
  });

  it("all go through wallClock", () => {
    const bare = Object.entries(tests).filter(([, text]) => /expect\((\w+\.)?(ms|built|took|elapsed|seconds|perPick)\)\.toBeLess\w*\((?!wallClock)/.test(text));
    expect(bare.map(([path]) => path)).toEqual([]);
    expect(Object.values(tests).filter((text) => text.includes("toBeLessThan(wallClock(")).length).toBeGreaterThan(1);
  });
});
