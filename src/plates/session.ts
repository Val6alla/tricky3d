// Several platforms in one project (store.ts Plate): each has its own parts, all have the same size, and one is shown.
// Everything else in the app works on the shown one. Adding, naming, removing and moving parts are one undo step each;
// showing another platform is none. Auto-arrange packs the shown parts and puts what does not fit onto more platforms.
import { checkPack, loadPack, methodLabel, packTargets } from "../arrange/pack";
import { arrangeJob, inTheWay, refusedNow } from "../arrange/session";
import { closeModes } from "../modes";
import { meshOperationRunning, WAIT_MESSAGE } from "../ops/meshOps";
import { allPlates, nextPartId, nextPlateId, useStore, type Part, type Plate } from "../store";
import { toast } from "../ui";
import { msg, namesOf, t, tn } from "../texts";

const s = () => useStore.getState();

/** "Platform 2", or the next number no platform has. */
export function freshPlateName(plates: readonly Plate[]): string {
  const taken = new Set(plates.map((p) => p.name));
  let n = 1;
  while (taken.has(`Platform ${n}`)) n++;
  return `Platform ${n}`;
}

/** True when the platforms may change now: no mode is open any more, and no operation runs on the parts. */
async function free(): Promise<boolean> {
  if (meshOperationRunning()) {
    toast(WAIT_MESSAGE);
    return false;
  }
  return closeModes();
}

export async function showPlate(id: string): Promise<void> {
  if (id !== s().plate && (await free())) s().setPlates(allPlates(s()), id, null);
}

/** Adds an empty platform and shows it. */
export async function addPlate(): Promise<void> {
  if (!(await free())) return;
  const plates = allPlates(s());
  const plate: Plate = { id: nextPlateId(), name: freshPlateName(plates), parts: [] };
  s().setPlates([...plates, plate], plate.id, msg("Add platform"));
}

export function renamePlate(id: string, name: string): void {
  const plates = allPlates(s());
  const to = name.trim();
  if (!to || plates.find((p) => p.id === id)?.name === to) return;
  s().setPlates(plates.map((p) => (p.id === id ? { ...p, name: to } : p)), s().plate, msg("Rename platform"));
}

/** Removes a platform with its parts; the last one stays. */
export async function removePlate(id: string): Promise<void> {
  if (!(await free())) return;
  const plates = allPlates(s());
  const at = plates.findIndex((p) => p.id === id);
  if (at < 0 || plates.length < 2) return;
  const left = plates.filter((p) => p.id !== id);
  s().setPlates(left, id === s().plate ? left[Math.max(0, at - 1)].id : s().plate, msg("Remove platform"));
  const n = plates[at].parts.length;
  if (n > 0) toast(tn("Removed {platform} with {n} part. Undo brings it back.", "Removed {platform} with {n} parts. Undo brings it back.", n, { platform: plates[at].name }));
}

/** Moves the selected parts to platform `id`, at the same place on it. The shown platform stays. */
export async function moveToPlate(id: string): Promise<void> {
  if (!(await free())) return;
  const { parts, plate, selection } = s();
  const chosen = new Set(selection);
  const moved = parts.filter((p) => chosen.has(p.id) && !p.locked);
  const target = s().plates.find((p) => p.id === id);
  if (!target || id === plate) return;
  if (moved.length === 0) {
    toast(selection.length > 0 ? t("Locked parts do not move.") : t("Select the parts to move first."));
    return;
  }
  const going = new Set(moved);
  const plates = allPlates(s()).map((p) =>
    p.id === id ? { ...p, parts: [...p.parts, ...moved] } : p.id === plate ? { ...p, parts: p.parts.filter((q) => !going.has(q)) } : p,
  );
  s().setPlates(plates, plate, msg("Move to platform"));
  toast(tn("Moved {n} part to {platform}.", "Moved {n} parts to {platform}.", moved.length, { platform: target.name }));
}

/** More platforms than this in one Auto-arrange means the settings leave almost no room. */
const MOST_NEW = 50;

/**
 * Packs the shown platform's parts with the method and settings used last. What does not fit goes onto new platforms,
 * each with the shown one's no-build zones, until everything has a place; a part too big for an empty platform stays
 * beside the first. One undo step; Cancel at any time changes nothing.
 */
export async function autoArrange(): Promise<void> {
  if (refusedNow(t("Auto-arrange")) || !(await closeModes())) return;
  const start = s();
  const fields = { ...loadPack(), onlySelected: false };
  const check = checkPack(fields, start.platform[2]);
  if (!check.settings) {
    toast(t("{problem} Open {method} to change it.", { problem: check.problem, method: t(methodLabel(fields.method)) }), "warn");
    return;
  }
  const { targets, others } = packTargets(inTheWay(start), [], false);
  if (targets.length === 0) {
    toast(start.parts.length > 0 ? t("Every part is locked or hidden: there is nothing to arrange.") : t("There are no parts to arrange."));
    return;
  }
  const zones = others.filter((p) => p.zone);
  const matrices = new Map<string, number[]>();
  const added: Part[][] = [];
  let left = targets;
  for (let run = 0; left.length > 0 && run <= MOST_NEW; run++) {
    const answer = await arrangeJob(t("Auto-arrange"), "pack", { pack: check.settings }, left, run === 0 ? others : zones);
    if (!answer) return;
    const turns = (answer.matrices ?? []) as number[][];
    const fits = (answer.fits ?? []) as boolean[];
    const placed = left.flatMap((p, i) => (fits[i] ? [{ ...p, matrix: turns[i] }] : []));
    if (run === 0) left.forEach((p, i) => matrices.set(p.id, turns[i]));
    else if (placed.length === 0) break;
    else added.push(placed);
    left = left.filter((_, i) => !fits[i]);
  }
  const now = s();
  if (now.parts !== start.parts || now.plates !== start.plates || now.plate !== start.plate) {
    toast(t("The parts changed while Auto-arrange ran, so nothing was moved. Run it again."), "warn");
    return;
  }
  const gone = new Set(added.flat().map((p) => p.id));
  const stay = start.parts.filter((p) => !gone.has(p.id)).map((p) => (matrices.has(p.id) ? { ...p, matrix: matrices.get(p.id)! } : p));
  const plates = allPlates(start).map((p) => (p.id === start.plate ? { ...p, parts: stay } : p));
  for (const parts of added) {
    const copies = zones.map((z) => ({ ...z, id: nextPartId() }));
    plates.push({ id: nextPlateId(), name: freshPlateName(plates), parts: [...copies, ...parts] });
  }
  now.setPlates(plates, start.plate, msg("Auto-arrange"));
  const count = targets.length - left.length;
  const where = added.length === 0 ? t("on the platform") : t("on {n} platforms", { n: added.length + 1 });
  const names = namesOf(left.map((p) => p.name), 6);
  if (left.length > 0) toast(t("Arranged {count} of {n} parts {where}. Too big to fit, beside the platform: {names}.", { count, n: targets.length, where, names }), "warn");
  else toast(tn("Arranged {n} part {where}.", "Arranged {n} parts {where}.", count, { where }));
}
