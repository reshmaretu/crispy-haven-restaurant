import json

import frappe
from frappe import _


_AUDIT_FIELDS = {"event", "details", "status", "actor_user", "occurred_at_utc"}


def prevent_audit_comment_mutation(doc, method=None):
    if not getattr(doc, "name", None):
        return

    existing = frappe.db.get_value(
        "Comment",
        doc.name,
        ["comment_type", "reference_doctype", "reference_name", "content"],
        as_dict=True,
    )
    if _is_audit_comment(existing):
        frappe.throw(_("Business audit comments cannot be modified."), frappe.PermissionError)


def prevent_audit_comment_deletion(doc, method=None):
    if _is_audit_comment(doc):
        frappe.throw(_("Business audit comments cannot be deleted."), frappe.PermissionError)


def _is_audit_comment(comment):
    if (
        not comment
        or comment.get("comment_type") != "Info"
        or comment.get("reference_doctype") != "Sales Order"
    ):
        return False

    try:
        content = json.loads(comment.get("content") or "")
    except (TypeError, ValueError):
        return False

    return (
        isinstance(content, dict)
        and _AUDIT_FIELDS.issubset(content)
        and isinstance(content["event"], str)
        and isinstance(content["actor_user"], str)
        and isinstance(content["occurred_at_utc"], str)
    )
