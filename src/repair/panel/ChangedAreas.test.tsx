import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const view = vi.hoisted(() => ({ zoomToBounds: vi.fn(), holdView: vi.fn(() => () => {}) }));
vi.mock("../../viewport/api", () => ({ viewport: view, registerViewport: vi.fn() }));
// Server rendering reads a store's initial state, so the panel's state is given here.
const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../store", () => ({
  useRepair: Object.assign((pick: (s: Record<string, unknown>) => unknown) => pick(state.current), { subscribe: vi.fn() }),
}));

import type { ShapeCheck, ShapePlace } from "../types";
import { ChangedAreas, placeText, zoomToPlace } from "./ChangedAreas";

const place: ShapePlace = { kind: "lost", area: 12.3, distance: 0.314, bounds: [[0, 0, 0], [8, 1, 1]] };
const shape = (over: Partial<ShapeCheck> = {}): ShapeCheck => ({
  alarming: false,
  summary: ["The shape was kept.", "Volume 1.00 mm³."],
  places: [place],
  placeCount: 1,
  loose: [],
  codes: new Uint32Array(0),
  ...over,
});
const render = (check: ShapeCheck | null, showChanged = false) => {
  state.current = { session: check && { shape: check }, showChanged, shownPiece: null, setShowChanged: vi.fn() };
  return renderToStaticMarkup(<ChangedAreas />);
};

beforeEach(() => view.zoomToBounds.mockReset());

describe("ChangedAreas", () => {
  it("is absent until a run was checked", () => {
    expect(render(null)).toBe("");
  });

  it("says what changed, and lists the places only when asked", () => {
    const html = render(shape());
    expect(html).toContain("The shape was kept.");
    expect(html).toContain("Volume 1.00 mm³.");
    expect(html).toContain("Show changed areas");
    expect(html).not.toContain("rp-warning");
    expect(html).not.toContain("rp-place");
    const open = render(shape({ placeCount: 1201 }), true);
    expect(open).toContain("Lost 12.30 mm², 0.31 mm away");
    expect(open).toContain("1,200 smaller places are not listed.");
  });

  it("shows a failed check as a warning", () => {
    expect(render(shape({ alarming: true, summary: ["More changed."] }))).toMatch(/<p class="rp-warning"><svg.*<\/svg>More changed\.<\/p>/);
  });

  it("lists every piece that came loose, each with Show piece, and shows no button without one", () => {
    expect(render(shape())).not.toContain("Show piece");
    const loose = [
      { volume: 240, bounds: [[20, 20, 0], [23, 24, 20]] as ShapePlace["bounds"], triangle: 12 },
      { volume: 1, bounds: [[30, 0, 0], [31, 1, 1]] as ShapePlace["bounds"], triangle: 24 },
    ];
    const html = render(shape({ alarming: true, loose }));
    expect(html.match(/>Show piece</g)).toHaveLength(2);
    expect(html).toContain("3.00 × 4.00 × 20.00 mm, 240.00 mm³");
    expect(html).toContain("1.00 × 1.00 × 1.00 mm, 1.00 mm³");
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(2);
  });

  it("names a place and zooms to it with a margin", () => {
    expect(placeText({ ...place, kind: "filled" })).toBe("Hole closed 12.30 mm², 0.31 mm away");
    zoomToPlace(place);
    expect(view.zoomToBounds).toHaveBeenCalledWith({ min: [-2, -2, -2], max: [10, 3, 3] });
  });
});
