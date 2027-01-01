import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { TabId } from "../features";
import { tabMenuEntries } from "../menus/entries";
import { Menu } from "../menus/Menu";
import { t } from "../texts";

/** A drop-down of the tab row: File at the left, View after the tabs, Settings and Help at the right end. */
export function TabMenu({ tab, label, strong, onOpen }: { tab: TabId; label: string; strong?: boolean; onOpen?(): void }) {
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        type="button"
        className={`rb-tabmenu${strong ? " is-strong" : ""}${menuAt ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={menuAt !== null}
        onClick={(e) => {
          const el = e.currentTarget;
          if (!menuAt) onOpen?.();
          setMenuAt((open) => (open ? null : el));
        }}
      >
        {t(label)}
        <ChevronDown size={12} aria-hidden />
      </button>
      {menuAt && <Menu entries={tabMenuEntries(tab)} anchor={{ el: menuAt }} label={t(label)} onClose={() => setMenuAt(null)} />}
    </>
  );
}
