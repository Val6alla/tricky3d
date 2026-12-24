import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EXPORT_TYPES } from "../io/exportTypes";
import type { ExportOptions } from "../store";
import { ExportOptionsDialog } from "./ExportOptionsDialog";

const render = (count: number, options: ExportOptions) =>
  renderToStaticMarkup(<ExportOptionsDialog count={count} options={options} resolve={() => {}} onClose={() => {}} />);
/** Each radio button's label and whether it is checked. */
const choices = (html: string) =>
  [...html.matchAll(/(<input type="radio"[^>]*>)<span><span class="dlg-check-label">([^<]*)</g)].map((m) => [m[2], m[1].includes('checked=""')]);
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => [m[0].includes("dlg-btn-primary"), m[1]]);

describe("ExportOptionsDialog", () => {
  it("asks only for the STL type when one part is exported, opened on the options used last", () => {
    const html = render(1, { type: "stl", stl: "ascii", parts: "per-part" });
    expect(html).toContain("Export 1 part");
    expect(html).toContain("STL type");
    expect(html).not.toContain("Several parts");
    expect(choices(html)).toEqual([
      ["Binary", false],
      ["ASCII", true],
    ]);
    expect(html).toContain("exactly where they sit on the platform");
    expect(buttons(html)).toEqual([
      [false, "Cancel"],
      [true, "Continue"],
    ]);
  });

  it("asks for the file type first, with every type, and for the STL type only when STL is picked", () => {
    const html = render(1, { type: "stl", stl: "binary", parts: "one-file" });
    const types = [...html.matchAll(/<option value="([^"]*)"( selected="")?>([^<]*)</g)].map((m) => [m[1], m[3], Boolean(m[2])]);
    expect(types.map(([value]) => value)).toEqual(EXPORT_TYPES);
    expect(types[0]).toEqual(["stl", "STL (*.stl)", true]);
    expect(html.indexOf("File type")).toBeLessThan(html.indexOf("STL type"));
    const obj = render(1, { type: "obj", stl: "binary", parts: "one-file" });
    expect(obj).toContain('<option value="obj" selected="">OBJ (*.obj)</option>');
    expect(obj).not.toContain("STL type");
    expect(choices(obj)).toEqual([]);
  });

  it("adds one file, one file per part or one file per shell for several parts, binary STL and one file by default", () => {
    const html = render(3, { type: "stl", stl: "binary", parts: "one-file" });
    expect(html).toContain("Export 3 parts");
    expect(choices(html)).toEqual([
      ["Binary", true],
      ["ASCII", false],
      ["One file with all parts", true],
      ["One file per part", false],
      ["One file per shell", false],
    ]);
    expect(choices(render(3, { type: "stl", stl: "binary", parts: "per-part" })).slice(2)).toEqual([
      ["One file with all parts", false],
      ["One file per part", true],
      ["One file per shell", false],
    ]);
    expect(choices(render(3, { type: "stl", stl: "binary", parts: "per-shell" })).slice(2)).toEqual([
      ["One file with all parts", false],
      ["One file per part", false],
      ["One file per shell", true],
    ]);
  });

  it("offers one file per shell for one part made of loose pieces", () => {
    const html = renderToStaticMarkup(
      <ExportOptionsDialog count={1} shells={3} options={{ type: "stl", stl: "binary", parts: "one-file" }} resolve={() => {}} onClose={() => {}} />,
    );
    expect(choices(html).slice(2)).toEqual([
      ["One file with all parts", true],
      ["One file per shell", false],
    ]);
    // One part of one piece has nothing to choose.
    expect(choices(render(1, { type: "stl", stl: "binary", parts: "per-shell" }))).toHaveLength(2);
  });
});
