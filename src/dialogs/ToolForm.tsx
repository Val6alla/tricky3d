import type { KeyboardEvent, ReactNode } from "react";
import { useUi } from "../ui";
import { t } from "../texts";

interface ToolFormProps {
  onApply(): void;
  applyLabel?: string;
  applyDisabled?: boolean;
  /** Buttons between Apply and Close. */
  extra?: ReactNode;
  children: ReactNode;
}

/** A tool's fields with Apply and Close under them. Apply leaves the panel open; Enter in a field applies too. */
export function ToolForm({ onApply, applyLabel = t("Apply"), applyDisabled = false, extra, children }: ToolFormProps) {
  const close = () => useUi.getState().setPanelTool(null);
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!applyDisabled) onApply();
    }
  }
  return (
    <div className="tool-form" onKeyDown={onKeyDown}>
      <div className="an-body">{children}</div>
      <div className="an-actions">
        <button type="button" className="dlg-btn dlg-btn-primary" disabled={applyDisabled} onClick={onApply}>
          {applyLabel}
        </button>
        {extra}
        <button type="button" className="dlg-btn" onClick={close}>
          {t("Close")}
        </button>
      </div>
    </div>
  );
}
