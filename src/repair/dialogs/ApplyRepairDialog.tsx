// Repair mode › Apply repair: one window with what the repair changed, the warning when there is one, the pieces that
// came loose, and how the working copy goes into the parts list. The three choices are the designed ones, Remove old
// part first and picked; src/repair/session.ts makes the choice one main undo step "Repair".
import { useEffect, useId, useMemo, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Dialog } from "../../dialogs/Dialog";
import { formatCount } from "../../info";
import { pieceText } from "../../loose/carry";
import { useStore } from "../../store";
import { badgeText, checkFromStatus } from "../badges";
import { togglePiece } from "../pieces";
import { applyRepair, failedChecks, lastCheck, repairedPartName, workingCopyChanged } from "../session";
import { useRepair } from "../store";
import type { ApplyMode, LoosePiece, RepairSession, RepairStatus } from "../types";
import "./dialogs.css";
import { t } from "../../texts";

export interface ApplyChoice {
  mode: ApplyMode;
  label: string;
  help: string;
}

/** The dialog's choices in order, worded for the part named `partName`. */
export function applyChoices(partName: string): ApplyChoice[] {
  return [
    { mode: "remove", label: t("Remove old part"), help: t("The repaired part takes the old part's place, name and colour.") },
    { mode: "keep", label: t("Keep old part"), help: t("The repaired part is added after it as “{partName} (repaired)”.", { partName }) },
    { mode: "compare", label: t("Keep old part and compare"), help: t("Both parts stay, with the old one made transparent.") },
  ];
}

/** What the working copy still needs, from its last status ("Needs repair: 4 holes"); null when fine or not known. */
export function applyWarning(status: RepairStatus | null): string | null {
  return status ? badgeText(checkFromStatus(status)) : null;
}

/**
 * What the repair did, in one or two lines, and what to look at before applying. The shape check of the last script or
 * Wrap has both; a warning of an earlier one stands too, since a later edit does not clear it.
 */
export function applySummary(current: Pick<RepairSession, "mesh" | "initialMesh" | "past" | "status">): { changes: string[]; warnings: string[] } {
  const warnings = [...new Set(failedChecks(current).map((s) => s.summary[0]))];
  const needs = applyWarning(current.status);
  if (needs) warnings.push(needs);
  const changes = (lastCheck(current)?.summary ?? []).filter((line) => !warnings.includes(line)).slice(0, 2);
  if (changes.length === 0) {
    const [was, is] = [current.initialMesh, current.mesh].map((m) => m.indices.length / 3);
    changes.push(was === is ? t("The part still has {n} triangles.", { n: formatCount(is) }) : t("The part went from {was} to {n} triangles.", { was: formatCount(was), n: formatCount(is) }));
  }
  return { changes, warnings };
}

/** Apply: closes the dialog, then applies the repair (which leaves repair mode, or says with a toast why not). */
export function confirmApply(mode: ApplyMode, onClose: () => void): void {
  onClose();
  applyRepair(mode);
}

/** Show piece: closes the dialog and shows loose piece `index`; the repair and the list stay as they are. */
export function lookAtPiece(index: number, onClose: () => void): void {
  onClose();
  if (useRepair.getState().shownPiece !== index) togglePiece(index);
}

export function ApplyRepairDialog({ onClose }: { onClose(): void }) {
  const session = useRepair((s) => s.session);
  // The part can be renamed in repair mode; Keep old part names the result after its name now, as applyRepair does.
  const parts = useStore((s) => s.parts);
  const changed = useMemo(() => (session ? workingCopyChanged(session) : false), [session?.mesh, session?.initialMesh]);

  // Repair mode can end while the dialog is open; then there is nothing to apply.
  useEffect(() => {
    if (!session) onClose();
  }, [session, onClose]);

  if (!session) return null;
  return (
    <ApplyRepairForm
      partName={repairedPartName(session, parts)}
      changed={changed}
      {...applySummary(session)}
      pictures={!!parts.find((p) => p.id === session.partId && !!p.paint)}
      loose={session.shape?.loose ?? []}
      onClose={onClose}
    />
  );
}

export interface ApplyRepairFormProps {
  partName: string;
  /** False when the working copy is still the part as it was: applying then changes nothing. */
  changed: boolean;
  /** What the repair changed, one or two lines. */
  changes: string[];
  /** What to look at before applying. */
  warnings: string[];
  loose: readonly LoosePiece[];
  /** The part has pictures from its file; the repaired one keeps them as one colour per triangle. */
  pictures?: boolean;
  onClose(): void;
}

export function ApplyRepairForm({ partName, changed, changes, warnings, loose, pictures, onClose }: ApplyRepairFormProps) {
  const [mode, setMode] = useState<ApplyMode>("remove");
  const group = useId();

  return (
    <Dialog title={t("Apply repair")} onClose={onClose} onOk={() => confirmApply(mode, onClose)} okLabel={t("Apply")}>
      {changed ? (
        <div className="rp-apply-changes">
          {changes.map((line) => (
            <p key={line} className="dlg-note">
              {line}
            </p>
          ))}
          {warnings.map((line) => (
            <p key={line} className="rp-warning">
              <TriangleAlert size={13} aria-hidden="true" />
              {line}
            </p>
          ))}
        </div>
      ) : (
        <p className="dlg-note">{t("Nothing was changed, so the part stays as it was.")}</p>
      )}
      {changed && pictures && <p className="dlg-note">{t("The pictures of the part's file become one colour per triangle.")}</p>}
      {changed && loose.length > 0 && (
        <>
          <ul className="rp-apply-pieces" aria-label={t("Loose pieces")}>
            {loose.map((piece, i) => (
              <li key={i}>
                <span>{pieceText(piece)}</span>
                <button type="button" className="clip-btn" title={t("Close this window and show the piece. The repair stays open.")} onClick={() => lookAtPiece(i, onClose)}>
                  {t("Show piece")}
                </button>
              </li>
            ))}
          </ul>
          <p className="dlg-note">{t("Loose pieces stay listed under the part in the parts tree.")}</p>
        </>
      )}
      <div className="dlg-choices" role="radiogroup" aria-label={t("Apply repair")}>
        {applyChoices(partName).map((c) => (
          <label key={c.mode} className="dlg-check">
            <input type="radio" name={group} checked={mode === c.mode} onChange={() => setMode(c.mode)} />
            <span>
              <span className="dlg-check-label">{t(c.label)}</span>
              <span className="dlg-help">{t(c.help)}</span>
            </span>
          </label>
        ))}
      </div>
    </Dialog>
  );
}
