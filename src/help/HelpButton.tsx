import { useUi } from "../ui";
import "./help.css";

/** The small ? of a tool panel or a tool window: opens the tool's own page. */
export function HelpButton({ topic }: { topic: string }) {
  return (
    <button type="button" className="help-button" aria-label="Help" title="Help for this tool" onClick={() => useUi.getState().openHelp(topic)}>
      ?
    </button>
  );
}
