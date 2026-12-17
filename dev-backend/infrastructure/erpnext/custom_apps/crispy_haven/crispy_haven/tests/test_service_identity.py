from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven.service_identity import SERVICE_ROLE, _ensure_role


class TestServiceIdentityRole(TestCase):
    @patch("crispy_haven.service_identity.frappe.get_doc")
    @patch("crispy_haven.service_identity.frappe.db.exists", return_value=True)
    def test_existing_role_is_promoted_to_desk_access(self, exists, get_doc):
        role = frappe._dict({"desk_access": 0})
        role.save = Mock()
        get_doc.return_value = role

        _ensure_role()

        self.assertEqual(role.desk_access, 1)
        role.save.assert_called_once_with(ignore_permissions=True)
        get_doc.assert_called_once_with("Role", SERVICE_ROLE)

    @patch("crispy_haven.service_identity.frappe.get_doc")
    @patch("crispy_haven.service_identity.frappe.db.exists", return_value=False)
    def test_new_role_allows_desk_access(self, exists, get_doc):
        get_doc.return_value.insert.return_value = None

        _ensure_role()

        get_doc.assert_called_once_with(
            {
                "doctype": "Role",
                "role_name": SERVICE_ROLE,
                "is_custom": 1,
                "desk_access": 1,
            }
        )
