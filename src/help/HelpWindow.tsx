import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "../dialogs/Dialog";
import { useShortcuts } from "../shortcuts";
import { useUi } from "../ui";
import { readPages } from "./pages";
import { findPages, type Block, type Inline } from "./text";
import "./help.css";
import { t } from "../texts";

function Line({ inline }: { inline: Inline[] }) {
  return inline.map((i, n) => {
    switch (i.kind) {
      case "text":
        return i.text;
      case "bold":
        return <strong key={n}>{i.text}</strong>;
      case "key":
        return <kbd key={n}>{i.text}</kbd>;
      case "link":
        return (
          <button key={n} type="button" className="help-link" onClick={() => useUi.getState().openHelp(i.to)}>
            {i.text}
          </button>
        );
    }
  });
}

function BlockView({ block }: { block: Block }) {
  if (block.kind !== "list") {
    const Text = block.kind === "heading" ? "h4" : "p";
    return (
      <Text>
        <Line inline={block.inline} />
      </Text>
    );
  }
  const List = block.ordered ? "ol" : "ul";
  return (
    <List>
      {block.items.map((item, i) => (
        <li key={i}>
          <Line inline={item} />
        </li>
      ))}
    </List>
  );
}

/** Help › tricky3D Help: the list of pages with a search field on the left, the page on the right. It stands over any other window, which stays as it is. */
export function HelpWindow({ topic, onClose }: { topic: string; onClose(): void }) {
  const [query, setQuery] = useState("");
  const overrides = useShortcuts((s) => s.overrides);
  const pages = useMemo(readPages, [overrides]);
  const found = useMemo(() => findPages(pages, query), [pages, query]);
  const page = pages.find((p) => p.id === topic) ?? pages[0];
  const textRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const open = useUi.getState().openHelp;

  useEffect(() => {
    textRef.current?.scrollTo(0, 0);
    listRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [topic]);

  return (
    <Dialog title={t("tricky3D Help")} onClose={onClose} className="dlg-help-window" help={null}>
      <div className="help">
        <nav className="help-side" aria-label={t("Pages")}>
          <input
            className="dlg-input"
            type="text"
            aria-label={t("Search the help")}
            placeholder={t("Search")}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              // Enter would close the window.
              e.preventDefault();
              e.stopPropagation();
              if (found[0]) open(found[0].id);
            }}
          />
          <div ref={listRef} className="help-list">
            {found.map((p) => (
              <button key={p.id} type="button" className="help-item" aria-current={p.id === page.id ? "page" : undefined} onClick={() => open(p.id)}>
                {p.title}
              </button>
            ))}
            {found.length === 0 && <p className="dlg-muted">{t("No page has these words.")}</p>}
          </div>
        </nav>
        <article ref={textRef} className="help-page" tabIndex={0} aria-label={page.title}>
          <h3>{page.title}</h3>
          {page.blocks.map((b, i) => (
            <BlockView key={i} block={b} />
          ))}
        </article>
      </div>
    </Dialog>
  );
}
