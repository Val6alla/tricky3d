import { useId, useState } from "react";
import { EXPORT_TYPES } from "../io/exportTypes";
import type { ExportType } from "../io/ipc";
import type { ExportOptions } from "../store";
import { Dialog } from "./Dialog";
import { answerPrompt } from "./PlacePromptDialog";
import { t } from "../texts";

export interface ExportOptionsDialogProps {
  /** How many parts are being exported; "Several parts" only shows for more than one, or for loose pieces. */
  count: number;
  /** How many shells (loose pieces) the parts have in all, when known; more than `count` offers one file per shell. */
  shells?: number;
  /** The options used last time. */
  options: ExportOptions;
  resolve(answer: ExportOptions | null): void;
  onClose(): void;
}

export const TYPE_NAMES: Record<ExportType, string> = { stl: "STL", "3mf": "3MF", obj: "OBJ", ply: "PLY", amf: "AMF", off: "OFF", wrl: "VRML", x3d: "X3D", "3ds": "3DS", gts: "GTS" };

function Choice({ name, checked, label, help, onPick }: { name: string; checked: boolean; label: string; help: string; onPick(): void }) {
  return (
    <label className="dlg-check">
      <input type="radio" name={name} checked={checked} onChange={onPick} />
      <span>
        <span className="dlg-check-label">{label}</span>
        <span className="dlg-help">{help}</span>
      </span>
    </label>
  );
}

/**
 * Export's options, before the system's save dialog: the file type, how STL is written and, for several parts, one file
 * or one file per part. It opens on the options used last time. Continue goes on to the save dialog; Cancel, Esc or a click
 * outside stops the export.
 */
export function ExportOptionsDialog({ count, shells = count, options, resolve, onClose }: ExportOptionsDialogProps) {
  const [type, setType] = useState(options.type);
  const [stl, setStl] = useState(options.stl);
  const [parts, setParts] = useState(options.parts);
  const typeId = useId();
  const stlName = useId();
  const partsName = useId();
  const stlTitle = useId();
  const partsTitle = useId();

  return (
    <Dialog
      title={count === 1 ? t("Export 1 part") : t("Export {n} parts", { n: count })}
      onClose={() => answerPrompt(resolve, onClose, null)}
      onOk={() => answerPrompt(resolve, onClose, { type, stl, parts })}
      okLabel={t("Continue")}
    >
      <div className="dlg-type">
        <label className="dlg-label" htmlFor={typeId}>
          {t("File type")}
        </label>
        <select id={typeId} className="dlg-input dlg-select" value={type} onChange={(e) => setType(EXPORT_TYPES.find((t) => t === e.target.value) ?? "stl")}>
          {EXPORT_TYPES.map((t) => (
            <option key={t} value={t}>
              {TYPE_NAMES[t]} (*.{t})
            </option>
          ))}
        </select>
      </div>
      {type === "stl" && (
        <section className="dlg-section" aria-labelledby={stlTitle}>
          <h3 id={stlTitle} className="dlg-section-title">
            {t("STL type")}
          </h3>
          <div className="dlg-choices" role="radiogroup" aria-labelledby={stlTitle}>
            <Choice name={stlName} checked={stl === "binary"} label={t("Binary")} help={t("Small and quick to read. Most programs expect this.")} onPick={() => setStl("binary")} />
            <Choice name={stlName} checked={stl === "ascii"} label="ASCII" help={t("Plain text you can read, several times larger.")} onPick={() => setStl("ascii")} />
          </div>
        </section>
      )}
      {(count > 1 || shells > count) && (
        <section className="dlg-section" aria-labelledby={partsTitle}>
          <h3 id={partsTitle} className="dlg-section-title">
            {t("Several parts")}
          </h3>
          <div className="dlg-choices" role="radiogroup" aria-labelledby={partsTitle}>
            <Choice
              name={partsName}
              checked={parts === "one-file"}
              label={t("One file with all parts")}
              help={t("You name the file in the next dialog.")}
              onPick={() => setParts("one-file")}
            />
            {count > 1 && (
              <Choice
                name={partsName}
                checked={parts === "per-part"}
                label={t("One file per part")}
                help={t("Each file is named after its part. In the next dialog, pick the folder.")}
                onPick={() => setParts("per-part")}
              />
            )}
            <Choice
              name={partsName}
              checked={parts === "per-shell"}
              label={t("One file per shell")}
              help={t("Each loose piece of a part gets a file of its own, named after the part with its number.")}
              onPick={() => setParts("per-shell")}
            />
          </div>
        </section>
      )}
      <p className="dlg-note">{t("Parts are written exactly where they sit on the platform, so they keep their places relative to each other.")}</p>
    </Dialog>
  );
}
