// Repair › Clean jagged seams: its one setting, and what to know before it runs.
import { useState } from "react";
import { Dialog } from "../../dialogs/Dialog";
import { NumberRow, within } from "../../dialogs/fields";
import "../../dialogs/transform.css";
import { cleanSeams, LIMIT } from "../seams";
import "./dialogs.css";

/** The limit the window opens with: the last one used. */
let last: string = String(LIMIT.usual);

export function CleanSeamsDialog({ onClose }: { onClose(): void }) {
  const [text, setText] = useState(last);
  const limit = within(text, LIMIT.least, LIMIT.most);
  return (
    <Dialog
      title="Clean jagged seams"
      onClose={onClose}
      okLabel="Clean"
      okDisabled={limit === null}
      onOk={() => {
        if (limit === null) return;
        last = text;
        // Closed first, so the progress window can open.
        onClose();
        void cleanSeams(limit);
      }}
    >
      <p className="dlg-help">Use this before the repair, on a part made of several bodies. Where a small body's surface runs almost level with a larger one's, it is sunk a little under it, so the joined part has no small teeth there.</p>
      <NumberRow label="Limit" value={text} bad={limit === null} onChange={setText} title="Surfaces closer together than this are cleaned." />
      {limit === null && (
        <p className="dlg-error" role="alert">
          Enter a limit from {LIMIT.least} to {LIMIT.most} mm.
        </p>
      )}
      <p className="dlg-note">Details raised less than the limit can disappear into the surface under them.</p>
    </Dialog>
  );
}
