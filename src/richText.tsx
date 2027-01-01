// A sentence with parts of its own look in it: tx("Press <b>Apply</b> to keep {what}.", { what: <kbd>…</kbd> }).
import { Fragment, type ReactNode } from "react";
import { template } from "./texts";

type Tag = (children: ReactNode) => ReactNode;
const TAGS: Record<string, Tag> = {
  b: (c) => <b>{c}</b>,
  strong: (c) => <strong>{c}</strong>,
  em: (c) => <em>{c}</em>,
  code: (c) => <code>{c}</code>,
  kbd: (c) => <kbd>{c}</kbd>,
};

/** The text in the current language, its {values} and <tags> put in as elements. Tags do not nest. */
export function tx(text: string, values: Readonly<Record<string, ReactNode>> = {}, tags: Readonly<Record<string, Tag>> = {}, context?: string): ReactNode {
  const n = values.n;
  const shown = template(text, typeof n === "number" || typeof n === "string" ? { n } : {}, context);
  const all: Record<string, Tag> = { ...TAGS, ...tags };
  const fill = (part: string) =>
    part.split(/(\{\w+\})/).map((piece, i) => {
      const name = /^\{(\w+)\}$/.exec(piece)?.[1];
      return <Fragment key={i}>{name !== undefined && name in values ? values[name] : piece}</Fragment>;
    });
  const out: ReactNode[] = [];
  let from = 0;
  for (const m of shown.matchAll(/<(\w+)>(.*?)<\/\1>/gs)) {
    const tag = all[m[1]];
    if (!tag) continue;
    out.push(...fill(shown.slice(from, m.index)), tag(fill(m[2])));
    from = m.index + m[0].length;
  }
  out.push(...fill(shown.slice(from)));
  return out.map((piece, i) => <Fragment key={i}>{piece}</Fragment>);
}
