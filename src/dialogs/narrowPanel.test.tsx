// The right panel can be 200 px wide. What fits there was measured in a browser; this keeps the part of it a
// test without a layout engine can see.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("../viewport/api", () => ({ viewport: {}, registerViewport: vi.fn() }));

import { makeBox, translation } from "../mesh";
import { useStore } from "../store";
import { TransformPanel } from "./TransformForms";

it("the angle's unit stays beside its field, apart from the angle buttons", () => {
  const part = { id: "a", name: "a", mesh: makeBox([20, 20, 20]), matrix: translation(-1234.567, 0, 0), visible: true, transparent: false, locked: false, color: "#a9b1bc" };
  // Static rendering reads the store's first state.
  Object.assign(useStore.getInitialState(), { parts: [part], selection: ["a"] });
  const html = renderToStaticMarkup(<TransformPanel mode="rotate" />);
  expect(html).toMatch(/<span class="tf-with-unit"><input[^>]*><span class="dlg-unit">°<\/span><\/span><span class="tf-chips">/);
});
