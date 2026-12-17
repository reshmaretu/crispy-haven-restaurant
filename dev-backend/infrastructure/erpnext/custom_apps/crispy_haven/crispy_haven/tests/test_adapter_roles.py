from unittest import TestCase
from unittest.mock import patch

import frappe

from crispy_haven.api import get_adapter_roles


class TestAdapterRoleLookup(TestCase):
    def test_returns_roles_for_the_authenticated_session_user(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "kitchen@example.test"
            with (
                patch("crispy_haven.api.frappe.db.get_value", return_value=1),
                patch(
                    "crispy_haven.api.frappe.get_roles",
                    return_value=["Kitchen Staff"],
                ) as get_roles,
            ):
                self.assertEqual(get_adapter_roles(), ["Kitchen Staff"])
                get_roles.assert_called_once_with("kitchen@example.test")
        finally:
            frappe.session.user = previous

    def test_guest_cannot_read_adapter_roles(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "Guest"
            with (
                patch("crispy_haven.api.frappe.db.get_value") as get_value,
                patch("crispy_haven.api.frappe.get_roles") as get_roles,
            ):
                with self.assertRaises(frappe.PermissionError):
                    get_adapter_roles()
                get_value.assert_not_called()
                get_roles.assert_not_called()
        finally:
            frappe.session.user = previous

    def test_disabled_session_user_cannot_refresh_adapter_roles(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "disabled@example.test"
            with (
                patch("crispy_haven.api.frappe.db.get_value", return_value=0),
                patch("crispy_haven.api.frappe.get_roles") as get_roles,
            ):
                with self.assertRaises(frappe.PermissionError):
                    get_adapter_roles()
                get_roles.assert_not_called()
        finally:
            frappe.session.user = previous
