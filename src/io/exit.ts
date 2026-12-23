import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { closeRepair } from "../repair/session";
import { confirmDiscard } from "./files";

/**
 * What closing the window asks first: about unapplied repair work, as New and Open do (closeRepair; repair mode never
 * changes the parts, so the unsaved-changes check alone would let it go), then about unsaved changes. False keeps the
 * window open: Cancel to either question, or a repair run still going.
 */
export async function mayCloseWindow(): Promise<boolean> {
  return (await closeRepair()) && (await confirmDiscard());
}

/** File › Exit: the same questions as the window's own close button. */
export async function exitApp(): Promise<void> {
  if (isTauri() && (await mayCloseWindow())) await getCurrentWindow().destroy();
}
