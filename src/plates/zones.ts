// No-build zones: parts turned into room that packing keeps clear (Part.zone), and back.
import { makeBox, translation } from "../mesh";
import { useStore, type AppState, type Vec3 } from "../store";
import { toast } from "../ui";
import { msg, tn } from "../texts";

const selectedOf = (s: AppState) => {
  const chosen = new Set(s.selection);
  return s.parts.filter((p) => chosen.has(p.id));
};

/** True when every selected part is a no-build zone. */
export function isZoneSelection(s: AppState): boolean {
  const parts = selectedOf(s);
  return parts.length > 0 && parts.every((p) => p.zone);
}

/** Set to no-build zone: the selected parts become zones, or parts again when they all are zones. One undo step. */
export function toggleZones(): void {
  const s = useStore.getState();
  const zone = !isZoneSelection(s);
  if (zone && !s.view.showZones) s.setView({ showZones: true });
  const n = selectedOf(s).length;
  s.patchParts(s.selection, { zone }, zone ? msg("Set to no-build zone") : msg("Turn back into parts"));
  if (zone) toast(tn("{n} part is a no-build zone now. Packing keeps clear of it.", "{n} parts are no-build zones now. Packing keeps clear of them.", n));
}

/** Adds a box as a no-build zone, its corner nearest the origin at `corner` on the platform. Returns its id. */
export function addZone(corner: readonly [number, number], size: Vec3): string {
  const s = useStore.getState();
  if (!s.view.showZones) s.setView({ showZones: true });
  const names = new Set(s.parts.map((p) => p.name));
  let n = 1;
  while (names.has(`No-build zone ${n}`)) n++;
  const matrix = translation(corner[0] + size[0] / 2, corner[1] + size[1] / 2, size[2] / 2);
  return s.addParts([{ name: `No-build zone ${n}`, mesh: makeBox(size), matrix, zone: true }], msg("Add no-build zone"))[0];
}
