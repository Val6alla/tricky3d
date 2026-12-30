import { useUi } from "../ui";
import "./help.css";
import { t } from "../texts";

/** The small ? of a tool panel or a tool window: opens the tool's own page. */
export function HelpButton({ topic }: { topic: string }) {
  return (
    <button type="button" className="help-button" aria-label={t("Help")} title={t("Help for this tool")} onClick={() => useUi.getState().openHelp(topic)}>
      ?
    </button>
  );
}
