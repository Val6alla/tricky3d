// Select by property: parts by name, size, volume, shells, triangles, damage and group.
import { worldVolume } from "../info";
import { partBounds } from "../mesh";
import { cachedStats, loadStats } from "../meshCache";
import { badgeText, cachedCheck, ensureMeshChecks } from "../repair/badges";
import type { Part } from "../store";

/** From and to, both included; null for no limit. */
export type Range = [number | null, number | null];
export type Damage = "any" | "damaged" | "fine";

export interface Rules {
  /** Part of the name, in any letter case; * stands for anything. */
  name: string;
  /** Longest side of the part's box, mm. */
  size: Range;
  /** mm³. */
  volume: Range;
  shells: Range;
  triangles: Range;
  damage: Damage;
  /** A group's name, "" for parts in none, null for any. */
  group: string | null;
}

export const ANY: Range = [null, null];
export const NO_RULES: Rules = { name: "", size: ANY, volume: ANY, shells: ANY, triangles: ANY, damage: "any", group: null };

const free = (r: Range) => r[0] === null && r[1] === null;
const inside = (v: number, [lo, hi]: Range) => (lo === null || v >= lo) && (hi === null || v <= hi);

export const hasRules = (r: Rules): boolean =>
  r.name.trim() !== "" || [r.size, r.volume, r.shells, r.triangles].some((x) => !free(x)) || r.damage !== "any" || r.group !== null;

function nameTest(text: string): (name: string) => boolean {
  const wanted = text.trim().toLowerCase();
  if (!wanted.includes("*")) return (name) => name.toLowerCase().includes(wanted);
  const pattern = new RegExp(`^${wanted.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return (name) => pattern.test(name.toLowerCase());
}

/** The parts all rules fit. One whose measurements a rule needs and that has none yet does not count. */
export function matching(parts: readonly Part[], rules: Rules): Part[] {
  const named = nameTest(rules.name);
  return parts.filter((p) => {
    if (!named(p.name) || (rules.group !== null && (p.group ?? "") !== rules.group)) return false;
    if (!inside(p.mesh.indices.length / 3, rules.triangles)) return false;
    if (!free(rules.size)) {
      const box = partBounds(p);
      if (!box || !inside(Math.max(...box.max.map((v, k) => v - box.min[k])), rules.size)) return false;
    }
    if (!free(rules.volume) || !free(rules.shells)) {
      const stats = cachedStats(p.mesh);
      if (!stats || !inside(Math.abs(worldVolume(stats.volume, p.matrix)), rules.volume) || !inside(stats.shells, rules.shells)) return false;
    }
    if (rules.damage === "any") return true;
    const check = cachedCheck(p.mesh);
    return check !== undefined && (badgeText(check) !== null) === (rules.damage === "damaged");
  });
}

/** Measures what the rules need and is not known yet. */
export async function prepare(parts: readonly Part[], rules: Rules): Promise<void> {
  if (!free(rules.volume) || !free(rules.shells)) await Promise.all(parts.map((p) => loadStats(p.mesh)));
  if (rules.damage !== "any") await ensureMeshChecks(parts.map((p) => p.id));
}
