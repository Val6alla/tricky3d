// Names made from a pattern: Rename by pattern and Export many parts at once.
import { partBounds } from "../mesh";
import type { Part } from "../store";
import { msg, t } from "../texts";

export interface NamePattern {
  pattern: string;
  /** What the first part's {n} is. */
  start: number;
  /** Swapped in {name} for `replace`; empty for nothing. */
  find: string;
  replace: string;
}

export const DEFAULT_PATTERN: NamePattern = { pattern: "{name}", start: 1, find: "", replace: "" };

export const PATTERN_HELP = msg("{name} is the part's name, {n} a number, {nnn} the number with three digits, {group} its group, {size} its size in mm. Anything else stays as written.");

const sizeText = (p: Part): string => {
  const box = partBounds(p);
  return box ? box.max.map((v, k) => String(Number((v - box.min[k]).toFixed(2)))).join("x") : "0x0x0";
};

/** What is wrong with the pattern, or null. */
export function patternProblem({ pattern, start }: NamePattern): string | null {
  if (pattern.trim() === "") return t("Type a pattern.");
  if (!Number.isInteger(start) || start < 0) return t("The first number must be a whole number, 0 or more.");
  const unknown = [...pattern.matchAll(/\{([^{}]*)\}/g)].find(([, word]) => !/^(name|group|size|n+)$/.test(word));
  return unknown ? t("{unknown} is not known. Use {name}, {n}, {group} or {size}.", { unknown: unknown[0] }) : null;
}

/** The name `p` makes for each part, numbered in the order given. A name that comes out empty stays the old one. */
export function patternNames(parts: readonly Part[], p: NamePattern): string[] {
  return parts.map((part, i) => {
    const words: Record<string, () => string> = {
      name: () => (p.find ? part.name.split(p.find).join(p.replace) : part.name),
      group: () => part.group ?? "",
      size: () => sizeText(part),
    };
    const name = p.pattern.replace(/\{(name|group|size|n+)\}/g, (_, word: string) => words[word]?.() ?? String(p.start + i).padStart(word.length, "0"));
    return name.trim() || part.name;
  });
}
