// Repair › Clean jagged seams: before a repair joins a part's bodies, sinks a small body's surface under a larger
// one's where the two nearly coincide (src-tauri/src/repair/seams.rs), then offers Extended repair.
import { toast, useUi } from "../ui";
import { withRepairSession } from "./home";
import { loadScripts, scriptById } from "./scripts";
import { runScript, runTool } from "./session";
import { useRepair } from "./store";
import { t } from "../texts";

/** The Limit setting, mm: as in seams.rs. */
export const LIMIT = { least: 0.01, most: 0.5, usual: 0.1 } as const;

const EXTENDED = "builtin.extended";

/** Opens the window, in repair mode. */
export function openCleanSeams(): Promise<void> {
  return withRepairSession(() => useUi.getState().openDialog({ kind: "repair-seams" }));
}

async function runExtended(): Promise<void> {
  const script = (await loadScripts()) ? scriptById(EXTENDED) : undefined;
  if (!script || !useRepair.getState().session) toast(t("That repair is no longer open."));
  else await runScript(script);
}

/** Cleans the seams of the working copy as one undo step. The triangles round the moved points stay selected. */
export async function cleanSeams(limit: number): Promise<void> {
  const result = await runTool("clean_seams", { limit }, { withStatus: false, announce: false });
  if (!result) return;
  toast(result.reports[0]?.message ?? "", "info", result.changed ? { label: t("Run Extended repair"), run: () => void runExtended() } : undefined);
}
