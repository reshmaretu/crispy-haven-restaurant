from unittest import TestCase
from unittest.mock import patch

from crispy_haven.role_setup import _ensure_operational_permissions


class TestOperationalPermissions(TestCase):
    @patch("crispy_haven.role_setup.frappe.get_doc")
    @patch("crispy_haven.role_setup.frappe.db.get_value", return_value=None)
    def test_kitchen_invoice_read_is_owner_limited_and_payment_entry_read_is_not_created(
        self, get_value, get_doc
    ):
        _ensure_operational_permissions()

        kitchen_financial_permissions = [
            values
            for (values,), _ in get_doc.call_args_list
            if values.get("doctype") == "Custom DocPerm"
            and values.get("parent") in ("Sales Invoice", "Payment Entry")
            and values.get("role") == "Kitchen Staff"
        ]
        invoice_permission = next(
            values for values in kitchen_financial_permissions
            if values["parent"] == "Sales Invoice"
        )
        self.assertEqual(invoice_permission["read"], 1)
        self.assertEqual(invoice_permission["if_owner"], 1)
        self.assertEqual(invoice_permission["write"], 0)
        self.assertEqual(invoice_permission["create"], 0)
        self.assertEqual(invoice_permission["submit"], 0)
        self.assertEqual(invoice_permission["cancel"], 0)
        self.assertEqual(invoice_permission["delete"], 0)
        self.assertFalse(any(
            values["parent"] == "Payment Entry"
            for values in kitchen_financial_permissions
        ))

    @patch("crispy_haven.role_setup.frappe.db.set_value")
    @patch("crispy_haven.role_setup.frappe.get_doc")
    @patch("crispy_haven.role_setup.frappe.db.get_value")
    def test_existing_cashier_invoice_permission_revokes_submit_and_delete(
        self, get_value, get_doc, set_value
    ):
        def existing_permission(_doctype, filters, _fields, as_dict):
            if filters["parent"] == "Sales Invoice" and filters["role"] == "Cashier":
                return {
                    "name": "PERM-CASHIER-SALES-INVOICE",
                    "read": 1,
                    "create": 1,
                    "write": 1,
                    "submit": 1,
                    "cancel": 1,
                    "delete": 1,
                }
            return None

        get_value.side_effect = existing_permission
        _ensure_operational_permissions()

        self.assertEqual(
            {
                args[2]: args[3]
                for args, kwargs in set_value.call_args_list
                if args[1] == "PERM-CASHIER-SALES-INVOICE"
            },
            {"write": 0, "submit": 0, "cancel": 0, "delete": 0},
        )

    @patch("crispy_haven.role_setup.frappe.get_doc")
    @patch("crispy_haven.role_setup.frappe.db.get_value", return_value=None)
    def test_cashier_can_read_items_without_mutation_permissions(self, get_value, get_doc):
        _ensure_operational_permissions()

        item_permission = next(
            values
            for (values,), _ in get_doc.call_args_list
            if values.get("doctype") == "Custom DocPerm"
            and values.get("parent") == "Item"
            and values.get("role") == "Cashier"
        )

        self.assertEqual(item_permission["read"], 1)
        self.assertEqual(item_permission["write"], 0)
        self.assertEqual(item_permission["create"], 0)
        self.assertEqual(item_permission["submit"], 0)

    @patch("crispy_haven.role_setup.frappe.get_doc")
    @patch("crispy_haven.role_setup.frappe.db.get_value", return_value=None)
    def test_cashier_can_create_draft_sales_invoices_without_submit_or_cancel(
        self, get_value, get_doc
    ):
        _ensure_operational_permissions()

        invoice_permission = next(
            values
            for (values,), _ in get_doc.call_args_list
            if values.get("doctype") == "Custom DocPerm"
            and values.get("parent") == "Sales Invoice"
            and values.get("role") == "Cashier"
        )

        self.assertEqual(invoice_permission["read"], 1)
        self.assertEqual(invoice_permission["write"], 0)
        self.assertEqual(invoice_permission["create"], 1)
        self.assertEqual(invoice_permission["submit"], 0)

    @patch("crispy_haven.role_setup.frappe.get_doc")
    @patch("crispy_haven.role_setup.frappe.db.get_value", return_value=None)
    def test_cashier_can_only_read_sales_orders(self, get_value, get_doc):
        _ensure_operational_permissions()

        order_permission = next(
            values
            for (values,), _ in get_doc.call_args_list
            if values.get("doctype") == "Custom DocPerm"
            and values.get("parent") == "Sales Order"
            and values.get("role") == "Cashier"
        )

        self.assertEqual(order_permission["read"], 1)
        self.assertEqual(order_permission["write"], 0)
        self.assertEqual(order_permission["create"], 0)
        self.assertEqual(order_permission["submit"], 0)
        self.assertEqual(order_permission["cancel"], 0)

    @patch("crispy_haven.role_setup.frappe.db.set_value")
    @patch("crispy_haven.role_setup.frappe.get_doc")
    @patch("crispy_haven.role_setup.frappe.db.get_value")
    def test_existing_broad_order_and_financial_permissions_are_revoked(
        self, get_value, get_doc, set_value
    ):
        existing_permissions = {
            ("Sales Order", "Cashier"): {
                "name": "PERM-CASHIER-SALES-ORDER",
                "read": 1,
                "write": 1,
                "create": 1,
                "submit": 1,
                "cancel": 1,
                "delete": 1,
            },
            ("Sales Invoice", "Kitchen Staff"): {
                "name": "PERM-KITCHEN-SALES-INVOICE",
                "read": 1,
                "if_owner": 0,
                "write": 1,
                "create": 1,
                "submit": 1,
                "cancel": 1,
                "delete": 1,
            },
            ("Payment Entry", "Kitchen Staff"): {
                "name": "PERM-KITCHEN-PAYMENT-ENTRY",
                "read": 1,
                "write": 1,
                "create": 1,
                "submit": 1,
                "cancel": 1,
                "delete": 1,
            },
        }
        get_value.side_effect = lambda _doctype, filters, _fields, as_dict: (
            existing_permissions.get((filters["parent"], filters["role"]))
        )

        _ensure_operational_permissions()

        updates = {}
        for args, _kwargs in set_value.call_args_list:
            if args[1] in {
                "PERM-CASHIER-SALES-ORDER",
                "PERM-KITCHEN-SALES-INVOICE",
                "PERM-KITCHEN-PAYMENT-ENTRY",
            }:
                updates.setdefault(args[1], {})[args[2]] = args[3]
        self.assertEqual(
            updates,
            {
                "PERM-CASHIER-SALES-ORDER": {
                    "write": 0,
                    "create": 0,
                    "submit": 0,
                    "cancel": 0,
                    "delete": 0,
                },
                "PERM-KITCHEN-SALES-INVOICE": {
                    "if_owner": 1,
                    "write": 0,
                    "create": 0,
                    "submit": 0,
                    "cancel": 0,
                    "delete": 0,
                },
                "PERM-KITCHEN-PAYMENT-ENTRY": {
                    "read": 0,
                    "write": 0,
                    "create": 0,
                    "submit": 0,
                    "cancel": 0,
                    "delete": 0,
                },
            },
        )
