// Platforms, Add no-build zone, and the platform picker over the parts tree.
import { Plus, SquareStack, Trash } from "lucide-react";
import { useState } from "react";
import { Dialog } from "../dialogs/Dialog";
import { NumberRow, SelectRow, within } from "../dialogs/fields";
import "../dialogs/transform.css";
import { allPlates, realParts, useStore, type Vec3 } from "../store";
import { useUi } from "../ui";
import { addPlate, moveToPlate, removePlate, renamePlate, showPlate } from "./session";
import { addZone } from "./zones";
import "./plates.css";
import { t } from "../texts";

const count = (n: number) => (n === 1 ? t("1 part") : t("{n} parts", { n }));

export function PlatesDialog({ onClose }: { onClose(): void }) {
  const state = useStore();
  const plates = allPlates(state);
  const others = plates.filter((p) => p.id !== state.plate);
  const [target, setTarget] = useState("");
  const to = others.find((p) => p.id === target) ?? others[0];
  return (
    <Dialog title={t("Platforms")} onClose={onClose} className="dlg-plates">
      <p className="dlg-help">{t("All platforms have the same size. The view, the tools and Export work on the one that is shown; Save keeps them all.")}</p>
      <ul className="pl-list">
        {plates.map((p) => (
          <li key={p.id}>
            <input type="radio" name="plate" checked={p.id === state.plate} aria-label={t("Show {name}", { name: p.name })} onChange={() => void showPlate(p.id)} />
            <input className="dlg-input" type="text" spellCheck={false} aria-label={t("Platform name")} key={p.name} defaultValue={p.name} onBlur={(e) => renamePlate(p.id, e.target.value)} />
            <span className="pl-count">{count(realParts(p.parts).length)}</span>
            <button type="button" className="dlg-btn" disabled={plates.length < 2} aria-label={t("Remove {name}", { name: p.name })} title={t("Remove the platform and its parts")} onClick={() => void removePlate(p.id)}>
              <Trash size={14} />
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="dlg-btn pl-add" onClick={() => void addPlate()}>
        <Plus size={14} />{" "}{t("Add platform")}
      </button>
      {to && (
        <div className="pl-move">
          <SelectRow label={t("Move the selected parts to")} value={to.id} options={others.map((p) => [p.id, p.name] as const)} onChange={setTarget} />
          <button type="button" className="dlg-btn" disabled={state.selection.length === 0} onClick={() => void moveToPlate(to.id)}>
            {t("Move {parts}", { parts: count(state.selection.length) })}
          </button>
        </div>
      )}
    </Dialog>
  );
}

export function ZoneDialog({ onClose }: { onClose(): void }) {
  const platform = useStore((s) => s.platform);
  const [at, setAt] = useState(["0", "0"]);
  const [size, setSize] = useState(() => ["20", "20", String(platform[2])]);
  const corner = at.map((v) => within(v, -10000, 10000));
  const sides = size.map((v) => within(v, 0.1, 10000));
  const ok = [...corner, ...sides].every((v) => v !== null);
  const put = (list: string[], set: (v: string[]) => void, i: number) => (v: string) => set(list.map((old, k) => (k === i ? v : old)));
  return (
    <Dialog
      title={t("Add no-build zone")}
      onClose={onClose}
      okLabel={t("Add")}
      okDisabled={!ok}
      onOk={() => {
        addZone(corner as [number, number], sides as Vec3);
        onClose();
      }}
    >
      <p className="dlg-help">{t("Packing keeps clear of this box. Move or scale it like a part; Export leaves it out.")}</p>
      <NumberRow label={t("From the left side")} value={at[0]} bad={corner[0] === null} onChange={put(at, setAt, 0)} />
      <NumberRow label={t("From the front side")} value={at[1]} bad={corner[1] === null} onChange={put(at, setAt, 1)} />
      <NumberRow label={t("Width (X)")} value={size[0]} bad={sides[0] === null} onChange={put(size, setSize, 0)} />
      <NumberRow label={t("Depth (Y)")} value={size[1]} bad={sides[1] === null} onChange={put(size, setSize, 1)} />
      <NumberRow label={t("Height (Z)")} value={size[2]} bad={sides[2] === null} onChange={put(size, setSize, 2)} />
      {!ok && (
        <p className="dlg-error" role="alert">
          {t("Enter sides of 0.1 mm or more.")}
        </p>
      )}
    </Dialog>
  );
}

/** Over the parts tree while the project has several platforms: which one is shown. */
export function PlateBar() {
  const plates = useStore((s) => s.plates);
  const plate = useStore((s) => s.plate);
  if (plates.length < 2) return null;
  return (
    <div className="pl-bar">
      <select className="dlg-input dlg-select" aria-label={t("Shown platform")} value={plate} onChange={(e) => void showPlate(e.target.value)}>
        {plates.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <button type="button" className="dlg-btn" aria-label={t("Platforms…")} title={t("Platforms…")} onClick={() => useUi.getState().openDialog({ kind: "plates" })}>
        <SquareStack size={14} />
      </button>
    </div>
  );
}
