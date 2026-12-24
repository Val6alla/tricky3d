import { CircleAlert, TriangleAlert } from "lucide-react";
import { useUi, type ToastItem } from "../ui";
import "./layout.css";

function ToastIcon({ kind }: { kind: ToastItem["kind"] }) {
  if (kind === "warn") return <TriangleAlert size={15} className="toast-icon" />;
  if (kind === "error") return <CircleAlert size={15} className="toast-icon" />;
  return null;
}

export function Toaster() {
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);

  // The live region stays mounted so screen readers announce toasts added to it.
  return (
    <div className="toaster" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <button type="button" className="toast-body" title="Click to dismiss" onClick={() => dismiss(t.id)}>
            <ToastIcon kind={t.kind} />
            <span className="toast-message">{t.message}</span>
          </button>
          {t.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                dismiss(t.id);
                t.action?.run();
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
