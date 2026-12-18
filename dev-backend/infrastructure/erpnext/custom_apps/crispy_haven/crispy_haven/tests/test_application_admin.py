from unittest import TestCase
from datetime import datetime
from unittest.mock import patch

import frappe

from crispy_haven.api import COMPANY, WAREHOUSE, get_application_admin_overview


class TestApplicationAdminOverview(TestCase):
    def setUp(self):
        self.previous_user = frappe.session.user
        frappe.session.user = "admin.operator@example.test"

    def tearDown(self):
        frappe.session.user = self.previous_user

    @patch("crispy_haven.api.frappe.get_roles", return_value=["Cashier"])
    @patch("crispy_haven.api.frappe.db.get_value", return_value=1)
    def test_non_admin_role_is_denied(self, get_value, get_roles):
        with self.assertRaises(frappe.PermissionError):
            get_application_admin_overview()
        get_roles.assert_called_once_with("admin.operator@example.test")

    @patch(
        "crispy_haven.api.frappe.get_roles",
        return_value=["Crispy Haven Application Admin", "Cashier"],
    )
    @patch("crispy_haven.api.frappe.db.get_value", return_value=1)
    def test_admin_role_combined_with_another_capability_is_denied(self, get_value, get_roles):
        with self.assertRaises(frappe.PermissionError):
            get_application_admin_overview()
        get_roles.assert_called_once_with("admin.operator@example.test")

    @patch("crispy_haven.api.frappe.get_roles")
    @patch("crispy_haven.api.frappe.db.get_value", return_value=1)
    def test_builtin_platform_identities_are_denied(self, get_value, get_roles):
        for user in ("Guest", "Administrator"):
            frappe.session.user = user
            with self.assertRaises(frappe.PermissionError):
                get_application_admin_overview()
        get_roles.assert_not_called()

    @patch("crispy_haven.api.frappe.get_roles")
    @patch("crispy_haven.api.frappe.db.get_value", return_value=0)
    def test_disabled_user_is_denied(self, get_value, get_roles):
        with self.assertRaises(frappe.PermissionError):
            get_application_admin_overview()
        get_roles.assert_not_called()

    def test_application_admin_role_has_no_desk_or_doctype_permissions(self):
        role = frappe.get_doc("Role", "Crispy Haven Application Admin")
        self.assertTrue(role.is_custom)
        self.assertFalse(role.desk_access)
        permissions = frappe.get_all(
            "Custom DocPerm",
            filters={"role": role.name},
            fields=["name"],
        )
        self.assertEqual(permissions, [])

    @patch("crispy_haven.api.frappe.get_roles", return_value=["Crispy Haven Application Admin"])
    @patch("crispy_haven.api.frappe.db.get_value", return_value=1)
    @patch("crispy_haven.api.frappe.db.count", return_value=2)
    @patch("crispy_haven.api.frappe.db.exists", return_value=True)
    @patch("crispy_haven.api.frappe.get_all", return_value=[
        {
            "custom_ch_public_order_ref": "CH-PUBLIC-0001",
            "custom_ch_restaurant_status": "Preparing",
            "transaction_date": "2026-12-18",
            "grand_total": 250.0,
            "currency": "PHP",
        }
    ])
    @patch(
        "crispy_haven.api.frappe.utils.now_datetime",
        return_value=datetime(2026, 12, 18, 12, 0, 0),
    )
    def test_dedicated_admin_receives_minimal_public_projection(
        self, now_datetime, get_all, exists, count, get_value, get_roles
    ):
        result = get_application_admin_overview()
        self.assertEqual(result["orders"]["total"], 16)
        self.assertEqual(result["recentOrders"][0]["publicReference"], "CH-PUBLIC-0001")
        self.assertNotIn("name", result["recentOrders"][0])
        self.assertNotIn("customer", result["recentOrders"][0])
        self.assertIn("Pending", result["paymentAttempts"])
        expected_scope = {
            "custom_ch_client_ref": ["is", "set"],
            "custom_ch_public_order_ref": ["is", "set"],
            "docstatus": ["in", [1, 2]],
            "company": COMPANY,
            "set_warehouse": WAREHOUSE,
        }
        sales_order_count_calls = [
            call_args for call_args in count.call_args_list
            if call_args.args[0] == "Sales Order"
        ]
        self.assertEqual(len(sales_order_count_calls), 8)
        for call_args in sales_order_count_calls:
            filters = call_args.args[1]
            self.assertEqual(
                {key: filters[key] for key in expected_scope},
                expected_scope,
            )
            self.assertIn(filters.get("custom_ch_restaurant_status"), {
                "Awaiting Payment", "Awaiting Kitchen", "Preparing", "Ready",
                "Completed", "Voided", "Expired", "Rejected",
            })

        get_all.assert_called_once_with(
            "Sales Order",
            filters=expected_scope,
            fields=[
                "custom_ch_public_order_ref",
                "custom_ch_restaurant_status",
                "transaction_date",
                "grand_total",
                "currency",
            ],
            order_by="creation desc",
            limit_page_length=8,
        )
