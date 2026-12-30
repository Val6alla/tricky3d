import { CircleAlert, TriangleAlert } from "lucide-react";
import { useUi, type ToastItem } from "../ui";
import "./layout.css";
import { t } from "../texts";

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
      {toasts.map((item) => (
        <div key={item.id} className={`toast toast-${item.kind}`}>
          <button type="button" className="toast-body" title={t("Click to dismiss")} onClick={() => dismiss(item.id)}>
            <ToastIcon kind={item.kind} />
            <span className="toast-message">{item.message}</span>
          </button>
          {item.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                dismiss(item.id);
                item.action?.run();
              }}
            >
              {t(item.action.label)}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
