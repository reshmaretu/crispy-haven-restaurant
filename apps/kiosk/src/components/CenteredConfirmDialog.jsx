/**
 * Strictly centered confirmation modal used by all kiosk modals
 * (inactivity warning, item removal confirmation).
 *
 * Overlay: fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4
 * Box: surface card, rounded-2xl, shadow-2xl, flex-col items-center text-center
 */
export default function CenteredConfirmDialog({
  open,
  title,
  message,
  icon: Icon,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  onConfirm,
  onCancel,
}) {
  if (!open) return null;
  // Clicking the backdrop cancels; clicks inside the box are contained.
  return (
    <div
      className="modal-overlay"
      onClick={onCancel}
    >
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        {Icon && <div className="modal-icon" aria-hidden="true"><Icon size={24} /></div>}
        {title && <h2 className="modal-title">{title}</h2>}
        {message && <p className="modal-message">{message}</p>}
        <div className="modal-actions">
          <button type="button" className="modal-btn-cancel" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className="modal-btn-confirm" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
