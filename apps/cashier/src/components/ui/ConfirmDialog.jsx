import { useEffect, useRef } from "react";

export default function ConfirmDialog({ open, title, message, confirmLabel = "Confirm", cancelLabel = "Cancel", onConfirm, onCancel }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="confirm-dialog" aria-labelledby="confirm-dialog-title" onCancel={(e) => { e.preventDefault(); onCancel(); }}>
      <h2 id="confirm-dialog-title">{title}</h2>
      <p className="muted">{message}</p>
      <div className="row confirm-dialog__actions">
        <button className="btn btn--outline" onClick={onCancel}>{cancelLabel}</button>
        <button className="btn btn--primary" onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  );
}
