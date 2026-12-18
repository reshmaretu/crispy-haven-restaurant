import hashlib
import json
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven.api import sync_offline_operation


def payload_hash(operation_type, payload):
    canonical = json.dumps(
        {"operation_type": operation_type, "payload": payload},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


class TestOfflineOperations(TestCase):
    def test_create_is_persisted_with_payload_binding_and_audit_event(self):
        previous_user = frappe.session.user
        frappe.session.user = "adapter-service@example.test"
        operation = Mock()
        operation.insert.return_value = operation
        order = frappe._dict({"name": "SO-OFFLINE-1"})
        order_result = {
            "id": order.name,
            "public_order_ref": "public-offline-1",
            "status": "Awaiting Payment",
            "payment_status": "PENDING",
        }
        payload = {
            "items": [{"item_code": "ITEM-1", "qty": 1}],
            "order_type": "Take-out",
            "client_reference": "offline-client-001",
        }
        try:
            with (
                patch("crispy_haven.api.frappe.db.get_value", return_value=None),
                patch("crispy_haven.api.frappe.db.savepoint"),
                patch("crispy_haven.api.frappe.db.commit") as commit,
                patch("crispy_haven.api.frappe.get_doc", side_effect=[operation, order]) as get_doc,
                patch("crispy_haven.api.create_order", return_value=order_result) as create_order,
                patch("crispy_haven.api.frappe.as_json", return_value=json.dumps(order_result)),
                patch("crispy_haven.api._record_event") as record_event,
            ):
                result = sync_offline_operation(
                    "offline-create-001",
                    "device-kiosk-001",
                    "create",
                    payload,
                )

            self.assertEqual(result["status"], "Committed")
            self.assertFalse(result["replayed"])
            self.assertEqual(result["order"], order_result)
            self.assertEqual(operation.status, "Committed")
            self.assertEqual(operation.sales_order, order.name)
            get_doc.assert_any_call(
                {
                    "doctype": "Offline Operation",
                    "operation_key": hashlib.sha256(
                        b"device-kiosk-001|offline-create-001"
                    ).hexdigest(),
                    "operation_id": "offline-create-001",
                    "device_id": "device-kiosk-001",
                    "actor_user": "adapter-service@example.test",
                    "operation_type": "create",
                    "payload_hash": payload_hash("create", payload),
                    "status": "Processing",
                }
            )
            operation.save.assert_called_once_with(ignore_permissions=True)
            commit.assert_not_called()
            create_order.assert_called_once_with(
                payload["items"],
                payload["order_type"],
                payload["client_reference"],
            )
            record_event.assert_called_once()
        finally:
            frappe.session.user = previous_user

    def test_offline_edit_is_blocked_before_retry_lookup(self):
        previous_user = frappe.session.user
        frappe.session.user = "cashier@example.test"
        payload = {
            "public_order_ref": "public-offline-2",
            "items": [{"item_code": "ITEM-1", "qty": 1}],
        }
        try:
            with (
                patch("crispy_haven.api.frappe.db.get_value") as get_value,
                patch("crispy_haven.api.frappe.get_doc") as get_doc,
                patch("crispy_haven.api.modify_order") as modify_order,
            ):
                with self.assertRaises(frappe.PermissionError):
                    sync_offline_operation(
                        "offline-edit-001",
                        "device-cashier-001",
                        "edit",
                        payload,
                        actor_user="cashier@example.test",
                    )

            retry_lookups = [
                call for call in get_value.call_args_list
                if call.kwargs.get("doctype") == "Offline Operation"
                or (call.args and call.args[0] == "Offline Operation")
            ]
            self.assertEqual(retry_lookups, [])
            get_doc.assert_not_called()
            modify_order.assert_not_called()
        finally:
            frappe.session.user = previous_user

    def test_offline_void_is_blocked_before_idempotency_lookup(self):
        previous_user = frappe.session.user
        frappe.session.user = "cashier@example.test"
        payload = {"public_order_ref": "public-offline-3"}
        try:
            with (
                patch("crispy_haven.api.frappe.db.get_value") as get_value,
                patch("crispy_haven.api.frappe.get_doc") as get_doc,
            ):
                with self.assertRaises(frappe.PermissionError):
                    sync_offline_operation(
                        "offline-void-001",
                        "device-cashier-001",
                        "void",
                        payload,
                        actor_user="cashier@example.test",
                    )

            get_value.assert_not_called()
            get_doc.assert_not_called()
        finally:
            frappe.session.user = previous_user

    def test_payment_cannot_be_submitted_as_an_offline_operation(self):
        with (
            patch("crispy_haven.api.frappe.db.get_value") as get_value,
            patch("crispy_haven.api.frappe.get_doc") as get_doc,
        ):
            with self.assertRaises(frappe.ValidationError):
                sync_offline_operation(
                    "offline-payment-001",
                    "device-cashier-001",
                    "payment",
                    {"public_order_ref": "public-offline-6"},
                    actor_user="cashier@example.test",
                )

        get_value.assert_not_called()
        get_doc.assert_not_called()
