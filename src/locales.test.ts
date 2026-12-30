import { describe, expect, it } from "vitest";
import { LANGUAGES, readEntries } from "./texts";

interface Result {
  wrong: string[];
  missing: string[];
  outOfDate: { now: string; was: string }[];
  unused: string[];
}
interface Script {
  collect(): Map<string, { one: string | null; places: string[] }>;
  check(id: string, json: string, texts: Map<string, { one: string | null; places: string[] }>): Result;
}
const script = "../scripts/locales.mjs";
const { check, collect } = (await import(/* @vite-ignore */ script)) as Script;

const texts = new Map([
  ["Merge", { one: null, places: [] }],
  ["Saved {file}.", { one: null, places: [] }],
  ["{n} parts selected", { one: "{n} part selected", places: [] }],
  ["Close the holes of the part first.", { one: null, places: [] }],
  [" near {places} mm", { one: null, places: [] }],
]);
const of = (id: string, entries: unknown) => check(id, JSON.stringify(entries), texts);

describe("scripts/locales.mjs", () => {
  it("passes a language that is right, and lists what it misses", () => {
    const found = of("de", { Merge: "Vereinen", "Saved {file}.": "{file} gespeichert.", "{n} parts selected": { one: "Ein Teil gewählt", other: "{n} Teile gewählt" } });
    expect(found.wrong).toEqual([]);
    expect(found.missing).toEqual(["Close the holes of the part first.", " near {places} mm"]);
  });

  it("finds values that do not match", () => {
    expect(of("de", { "Saved {file}.": "Gespeichert." }).wrong).toEqual(['"Saved {file}." lost {file}']);
    expect(of("de", { Merge: "{n} vereinen" }).wrong).toEqual(['"Merge" has {n}, which the English does not']);
    expect(of("de", { " near {places} mm": "bei {places} mm" }).wrong).toHaveLength(1);
  });

  it("asks for every plural form of the language, with the number in it", () => {
    expect(of("sr", { "{n} parts selected": { one: "Izabran {n} deo", other: "Izabrano {n} delova" } }).wrong).toEqual(['"{n} parts selected" misses the plural forms few']);
    expect(of("de", { "{n} parts selected": "{n} Teile" }).wrong).toEqual(['"{n} parts selected" misses the plural forms other, one']);
    // Serbian says "one" for 21 too, so the number may not go.
    expect(of("sr", { "{n} parts selected": { one: "Izabran deo", few: "Izabrana {n} dela", other: "Izabrano {n} delova" } }).wrong).toEqual(['"{n} parts selected" lost {n} in "one"']);
    expect(of("ja", { "{n} parts selected": "{n}個の部品を選択中" }).wrong).toEqual([]);
  });

  it("names the old text beside the new one", () => {
    const found = of("de", { "Close the holes of a part first.": "Erst die Löcher schließen." });
    expect(found.outOfDate).toEqual([{ now: "Close the holes of the part first.", was: "Close the holes of a part first." }]);
    expect(found.unused).toEqual(["Close the holes of a part first."]);
  });

  it("reports a broken file instead of stopping", () => {
    expect(check("de", "{", texts).wrong).toHaveLength(1);
    expect(check("de", "[]", texts).wrong).toHaveLength(1);
  });
});

describe("src/locales", () => {
  const english = collect();

  it("has English texts to translate", () => expect(english.size).toBeGreaterThan(3000));

  const files = import.meta.glob<string>("./locales/*.json", { query: "?raw", import: "default", eager: true });
  it.each(Object.entries(files))("%s has nothing wrong in it, and the window reads all of it", (path, json) => {
    const id = path.slice("./locales/".length, -".json".length);
    expect(check(id, json, english).wrong).toEqual([]);
    expect(readEntries(json).size).toBe(Object.keys(JSON.parse(json) as object).length);
    expect(LANGUAGES.map((l) => l.id)).toContain(id);
  });
});
