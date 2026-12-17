import json
from unittest import TestCase
from unittest.mock import patch

import frappe

from crispy_haven.audit import (
    prevent_audit_comment_deletion,
    prevent_audit_comment_mutation,
)


def audit_comment(**overrides):
    comment = {
        "name": "COMMENT-AUDIT-1",
        "comment_type": "Info",
        "reference_doctype": "Sales Order",
        "reference_name": "SO-TEST",
        "content": json.dumps(
            {
                "event": "order_created",
                "details": "Synthetic test",
                "status": "Awaiting Payment",
                "actor_user": "cashier@example.test",
                "occurred_at_utc": "2026-12-14T00:00:00Z",
            }
        ),
    }
    comment.update(overrides)
    return frappe._dict(comment)


class TestAuditCommentIntegrity(TestCase):
    def test_existing_audit_comment_cannot_be_edited_even_if_fields_are_retargeted(self):
        stored = audit_comment()
        attempted = frappe._dict(
            {
                "name": stored.name,
                "comment_type": "Comment",
                "reference_doctype": "User",
                "reference_name": "cashier@example.test",
                "content": "Tampered",
            }
        )
        with patch(
            "crispy_haven.audit.frappe.db.get_value",
            return_value=stored,
        ):
            with self.assertRaises(frappe.PermissionError):
                prevent_audit_comment_mutation(attempted)

    def test_non_audit_comment_remains_editable(self):
        ordinary_comment = audit_comment(
            content=json.dumps({"message": "Ordinary note"}),
        )
        with patch(
            "crispy_haven.audit.frappe.db.get_value",
            return_value=ordinary_comment,
        ):
            prevent_audit_comment_mutation(ordinary_comment)

    def test_audit_comment_cannot_be_deleted_even_with_permission_bypass(self):
        with self.assertRaises(frappe.PermissionError):
            prevent_audit_comment_deletion(audit_comment())

    def test_ordinary_comment_can_be_deleted(self):
        ordinary_comment = audit_comment(content=json.dumps({"message": "Ordinary note"}))

        prevent_audit_comment_deletion(ordinary_comment)
