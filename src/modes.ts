// Leaving whatever mode is open, before the parts it works on go away: New project, Open, and showing another platform.
import { closeCollisions } from "./analysis/collisions";
import { closeAnalysisView } from "./analysis/session";
import { closeBooleanMode } from "./boolean/session";
import { closeHollow } from "./hollow/session";
import { closePartLibrary } from "./library/session";
import { closeMeasure } from "./measure/session";
import { closeManipulate } from "./modify/session";
import { closeRepair } from "./repair/session";

/** Leaves repair mode, Boolean operations and every other mode, asking about changes; false when one stays open. */
export async function closeModes(): Promise<boolean> {
  if (!((await closeRepair()) && (await closeBooleanMode()))) return false;
  closePartLibrary();
  closeMeasure();
  closeAnalysisView();
  closeCollisions();
  closeHollow();
  closeManipulate();
  return true;
}
