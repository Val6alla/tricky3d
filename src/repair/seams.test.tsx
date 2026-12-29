import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ runTool: vi.fn(), runScript: vi.fn() }));
vi.mock("./session", () => session);
vi.mock("./home", () => ({ withRepairSession: (fn: () => void) => Promise.resolve(fn()) }));
const extended = { id: "builtin.extended", name: "Extended repair", actions: [] };
vi.mock("./scripts", () => ({ loadScripts: () => Promise.resolve(true), scriptById: (id: string) => (id === extended.id ? extended : undefined) }));

import { useUi } from "../ui";
import { CleanSeamsDialog } from "./dialogs/CleanSeamsDialog";
import { cleanSeams, openCleanSeams } from "./seams";
import { useRepair } from "./store";

beforeEach(() => {
  vi.stubGlobal("window", { setTimeout: () => 0 });
  session.runTool.mockReset();
  session.runScript.mockReset();
  useUi.setState({ toasts: [], dialog: null });
  useRepair.setState({ session: {} as never });
});

const answer = (changed: boolean, message: string) => session.runTool.mockResolvedValue({ changed, reports: [{ message }] });

describe("Clean jagged seams", () => {
  it("opens its window with the limit and what it can take away", async () => {
    await openCleanSeams();
    expect(useUi.getState().dialog).toEqual({ kind: "repair-seams" });
    const html = renderToStaticMarkup(<CleanSeamsDialog onClose={() => {}} />);
    expect(html).toContain('value="0.1"');
    expect(html).toContain("Details raised less than the limit can disappear into the surface under them.");
  });

  it("says what moved and offers Extended repair", async () => {
    answer(true, "Moved 12 points by at most 0.150 mm.");
    await cleanSeams(0.2);
    expect(session.runTool).toHaveBeenCalledWith("clean_seams", { limit: 0.2 }, { withStatus: false, announce: false });
    const [note] = useUi.getState().toasts;
    expect(note.message).toBe("Moved 12 points by at most 0.150 mm.");
    expect(note.action?.label).toBe("Run Extended repair");
    note.action?.run();
    await vi.waitFor(() => expect(session.runScript).toHaveBeenCalledWith(extended));
  });

  it("offers nothing when nothing moved, and is quiet when cancelled", async () => {
    answer(false, "Nothing was changed.");
    await cleanSeams(0.1);
    expect(useUi.getState().toasts[0].action).toBeUndefined();
    session.runTool.mockResolvedValue(null);
    await cleanSeams(0.1);
    expect(useUi.getState().toasts).toHaveLength(1);
  });
});
