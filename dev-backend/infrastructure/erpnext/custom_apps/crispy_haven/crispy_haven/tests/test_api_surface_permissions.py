from unittest import TestCase
from unittest.mock import patch

import frappe

from crispy_haven.permissions import restrict_m5_api_access


class TestApiSurfacePermissions(TestCase):
    def _check(self, user, roles, path, method="GET"):
        with (
            patch.dict(frappe.session, {"user": user}),
            patch.object(frappe, "get_roles", return_value=roles),
            patch.object(
                frappe,
                "request",
                frappe._dict({"path": path, "method": method}),
                create=True,
            ),
        ):
            restrict_m5_api_access()

    def test_cashier_can_reach_only_self_user_and_crispy_haven_methods(self):
        user = "m5-cashier-0123456789@example.test"
        self._check(
            user,
            ["Cashier", "All", "Guest"],
            f"/api/resource/User/{user}",
        )
        self._check(
            user,
            ["Cashier", "All", "Guest"],
            "/api/method/crispy_haven.api.get_order",
        )
        self._check(
            user,
            ["Cashier", "All", "Guest"],
            "/api/method/crispy_haven.api.get_receipt",
        )
        self._check(
            user,
            ["Cashier", "All", "Guest"],
            "/api/method/crispy_haven.api.get_adapter_roles",
        )
        self._check(
            user,
            ["Cashier", "All", "Guest"],
            "/api/method/crispy_haven.api.get_order",
        )

    def test_cashier_cannot_reach_generic_frappe_resources_or_methods(self):
        user = "m5-cashier-0123456789@example.test"
        for path in (
            "/api/resource/Comment",
            "/api/resource/Item",
            "/api/method/frappe.ping",
            "/api/method/frappe.get_list",
        ):
            with self.assertRaises(frappe.PermissionError):
                self._check(user, ["Cashier", "All", "Guest"], path)

    def test_service_can_reach_only_required_resource_reads_and_app_methods(self):
        user = "m5-adapter-0123456789@example.test"
        for path in (
            "/api/resource/Item",
            "/api/resource/Bin",
            "/api/resource/Item Price",
            "/api/resource/Warehouse/Main-Kitchen CH",
            "/api/method/frappe.ping",
            "/api/method/crispy_haven.api.get_order",
            "/api/method/crispy_haven.api.get_demo_payment_attempt_status",
            "/api/method/crispy_haven.api.submit_demo_payment_result",
        ):
            method = "POST" if any(name in path for name in (
                "get_demo_payment_attempt_status",
                "submit_demo_payment_result",
            )) else "GET"
            self._check(user, ["Crispy Haven Adapter Service", "All", "Guest"], path, method)

    def test_service_cannot_reach_generic_resources_or_user_records(self):
        user = "m5-adapter-0123456789@example.test"
        for path in (
            "/api/resource/Comment",
            "/api/resource/User/m5-adapter-0123456789@example.test",
            "/api/method/crispy_haven.api.get_adapter_roles",
            "/api/method/crispy_haven.api.get_order_status_history",
            "/api/method/frappe.get_list",
        ):
            with self.assertRaises(frappe.PermissionError):
                self._check(
                    user,
                    ["Crispy Haven Adapter Service", "All", "Guest"],
                    path,
                )

    def test_conflicting_or_privileged_m5_roles_are_denied(self):
        user = "m5-conflict-0123456789@example.test"
        for roles in (
            ["Cashier", "Kitchen Staff"],
            ["Crispy Haven Adapter Service", "Cashier"],
            ["Cashier", "System Manager"],
        ):
            with self.assertRaises(frappe.PermissionError):
                self._check(user, roles, "/api/method/crispy_haven.api.get_order")

    def test_non_m5_identity_is_not_restricted(self):
        self._check(
            "ordinary@example.test",
            ["All", "Guest"],
            "/api/resource/Comment",
        )

    def test_human_roles_cannot_cross_role_method_allowlists(self):
        with self.assertRaises(frappe.PermissionError):
            self._check(
                "m5-cashier-0123456789@example.test",
                ["Cashier", "All", "Guest"],
                "/api/method/crispy_haven.api.get_kitchen_queue",
            )
        with self.assertRaises(frappe.PermissionError):
            self._check(
                "m5-kitchen-0123456789@example.test",
                ["Kitchen Staff", "All", "Guest"],
                "/api/method/crispy_haven.api.list_orders",
            )

    def test_denial_logs_redacted_request_context(self):
        user = "m5-cashier-0123456789@example.test"
        with (
            patch.dict(frappe.session, {"user": user}),
            patch.object(frappe, "get_roles", return_value=["Cashier", "All", "Guest"]),
            patch.object(
                frappe,
                "request",
                frappe._dict({"path": "/api/resource/Comment", "method": "GET"}),
                create=True,
            ),
            patch.object(frappe, "log_error") as log_error,
        ):
            with self.assertRaises(frappe.PermissionError):
                restrict_m5_api_access()
        message = log_error.call_args.kwargs["message"]
        self.assertIn('"reason":"path-not-allowed"', message)
        self.assertIn(user, message)
        self.assertNotIn("Authorization", message)
        self.assertNotIn("Cookie", message)
