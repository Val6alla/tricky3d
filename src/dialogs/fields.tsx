// Rows of the tool panels' forms.
import { useId, type ReactNode } from "react";
import { parseField } from "../transformTools";

/** A number field with its unit. */
export function NumberRow({ label, unit = "mm", value, bad = false, disabled = false, title, onChange }: { label: string; unit?: string; value: string; bad?: boolean; disabled?: boolean; title?: string; onChange(value: string): void }) {
  const id = useId();
  return (
    <div className="tf-row" title={title}>
      <label className="dlg-label" htmlFor={id}>
        {label} {unit && <span className="dlg-unit">{unit}</span>}
      </label>
      <input id={id} className="dlg-input tf-num" type="text" inputMode="decimal" spellCheck={false} autoComplete="off" value={value} disabled={disabled} aria-invalid={bad || undefined} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function SelectRow<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange(value: T): void }) {
  return (
    <label className="tf-row">
      <span className="dlg-label">{label}</span>
      <select className="dlg-input dlg-select" value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CheckRow({ label, help, checked, disabled = false, onChange }: { label: string; help?: string; checked: boolean; disabled?: boolean; onChange(checked: boolean): void }) {
  return (
    <label className="dlg-check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="dlg-check-label">{label}</span>
        {help && <span className="dlg-help">{help}</span>}
      </span>
    </label>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="dlg-section" aria-labelledby={id}>
      <h3 id={id} className="dlg-section-title">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The number in a field, when it is from `lo` to `hi`; null when not. */
export function within(text: string, lo: number, hi: number): number | null {
  const v = parseField(text);
  return Number.isFinite(v) && v >= lo && v <= hi ? v : null;
}
