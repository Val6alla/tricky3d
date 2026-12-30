// Commands for colours and pictures from files: the switch, and the question before a tool drops them.
import { ask } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@tauri-apps/api/core";
import { useStore, type Part } from "../store";
import { toast } from "../ui";
import { hasColours, nextShown, NO_COLOURS } from "./paint";
import { msg, t } from "../texts";

export function toggleColours(): void {
  const { parts, selection, patchParts } = useStore.getState();
  const { ids, show } = nextShown(parts, selection);
  if (ids.length === 0) toast(`${t(NO_COLOURS)}.`);
  else patchParts(ids, { showColours: show }, show ? msg("Show texture and colour") : msg("Hide texture and colour"));
}

/** The selected parts whose colours a tool that makes new triangles would drop. */
export const colouredTargets = (): Part[] => {
  const { parts, selection } = useStore.getState();
  return parts.filter((p) => selection.includes(p.id) && !p.locked && hasColours(p));
};

export function lossText(parts: readonly Pick<Part, "name">[]): string {
  if (parts.length === 1) return t("\"{name}\" has colours or pictures from a file. This tool makes new triangles, so its result will not have them.", { name: parts[0].name });
  return t("{n} of the parts have colours or pictures from a file. This tool makes new triangles, so its result will not have them.", { n: parts.length });
}

/** Says that the colours will go and asks whether to go on. */
export async function mayDropColours(parts: readonly Part[], tool: string): Promise<boolean> {
  if (!isTauri()) {
    toast(lossText(parts), "warn");
    return true;
  }
  return ask(t("{parts} Go on?", { parts: lossText(parts) }), { title: t(tool), kind: "warning", okLabel: t("Go on"), cancelLabel: t("Cancel") });
}
