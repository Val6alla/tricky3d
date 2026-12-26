// Why the last cut was refused, kept in the panel until something it depends on changes: the message itself goes away.
import { useRef, useState } from "react";

interface Refusal {
  why: string;
  /** What the cut was run with. */
  of: readonly unknown[];
}

/** The refusal's reason while nothing it depends on has changed since. */
export const standingRefusal = (r: Refusal | null, now: readonly unknown[]): string | null => (r && r.of.every((x, i) => Object.is(x, now[i])) ? r.why : null);

/** The reason to show now, and how to set it once a cut is over (null: it was not refused). */
export function useRefusal(...now: readonly unknown[]): [string | null, (why: string | null) => void] {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const latest = useRef(now);
  latest.current = now;
  return [standingRefusal(refusal, now), (why) => setRefusal(why === null ? null : { why, of: latest.current })];
}
