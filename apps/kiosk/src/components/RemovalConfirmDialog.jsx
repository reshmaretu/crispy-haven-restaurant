import { Trash2 } from "lucide-react";
import CenteredConfirmDialog from "./CenteredConfirmDialog.jsx";

/**
 * Item removal confirmation modal (Stitch reference design).
 * Delegates overlay/box layout to CenteredConfirmDialog so every kiosk modal
 * shares the same strict center alignment.
 */
export default function RemovalConfirmDialog({ open, item, onCancel, onConfirm }) {
  return (
    <CenteredConfirmDialog
      open
      icon={Trash2}
      title={`Remove ${item.name} from tray?`}
      confirmLabel="Remove"
      cancelLabel="Cancel"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
