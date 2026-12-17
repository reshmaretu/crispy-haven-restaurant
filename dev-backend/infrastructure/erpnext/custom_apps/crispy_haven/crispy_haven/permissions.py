import json
from urllib.parse import unquote

import frappe
from frappe import _


HUMAN_ROLES = {
    "Cashier",
    "Cashier User",
    "Kitchen Staff",
    "Kitchen Staff User",
}
CASHIER_ROLES = {"Cashier", "Cashier User"}
KITCHEN_ROLES = {"Kitchen Staff", "Kitchen Staff User"}
SERVICE_ROLE = "Crispy Haven Adapter Service"
FORBIDDEN_ROLES = {
    "Administrator",
    "System Manager",
    "Restaurant Admin / Manager",
}
SERVICE_RESOURCE_DOCTYPES = {"Item", "Bin", "Item Price", "Warehouse"}
CASHIER_GET_METHODS = {
    "get_adapter_roles",
    "get_order",
    "get_order_status_history",
    "get_payment_attempt",
    "get_receipt",
    "list_orders",
}
CASHIER_POST_METHODS = {
    "cancel_payment_attempt",
    "complete_order",
    "modify_order",
    "record_payment",
    "refund_order",
    "simulate_card_payment_attempt",
    "start_payment_attempt",
    "void_order",
    "get_demo_payment_qr_payload",
}
KITCHEN_GET_METHODS = {
    "get_adapter_roles",
    "get_checklists",
    "get_kitchen_queue",
    "get_order",
}
KITCHEN_POST_METHODS = {
    "accept_order",
    "mark_ready",
    "reject_order",
    "update_checklist",
}
SERVICE_GET_METHODS = {
    "get_order",
    "get_order_by_client_reference",
    "get_public_status_snapshot",
}
SERVICE_POST_METHODS = {
    "create_order",
    "get_demo_payment_attempt_status",
    "submit_demo_payment_result",
    "sync_offline_operation",
}


def restrict_m5_api_access():
    user = str(frappe.session.user or "").strip()
    if not user or user in {"Guest", "Administrator"}:
        return

    roles = set(frappe.get_roles(user) or [])
    if not roles.intersection(HUMAN_ROLES | {SERVICE_ROLE}):
        return
    if FORBIDDEN_ROLES.intersection(roles):
        _deny("forbidden-role")

    is_cashier = bool(CASHIER_ROLES.intersection(roles))
    is_kitchen = bool(KITCHEN_ROLES.intersection(roles))
    is_service = SERVICE_ROLE in roles
    role_categories = sum((is_cashier, is_kitchen, is_service))
    if role_categories != 1:
        _deny("role-category-conflict")

    path = unquote(str(frappe.request.path or "")).rstrip("/")
    method = str(frappe.request.method or "").upper()
    if method == "OPTIONS":
        return

    if is_service:
        allowed = _service_request_allowed(path, method)
    else:
        allowed = _human_request_allowed(
            path,
            method,
            user,
            is_cashier=is_cashier,
            is_kitchen=is_kitchen,
        )
    if not allowed:
        _deny("path-not-allowed")


def _human_request_allowed(path, method, user, *, is_cashier, is_kitchen):
    if path in {"/api/method/login", "/api/method/logout"}:
        return True
    app_method = _app_method(path)
    if app_method:
        if is_cashier:
            return (
                (method == "GET" and app_method in CASHIER_GET_METHODS)
                or (method == "POST" and app_method in CASHIER_POST_METHODS)
            )
        if is_kitchen:
            return (
                (method == "GET" and app_method in KITCHEN_GET_METHODS)
                or (method == "POST" and app_method in KITCHEN_POST_METHODS)
            )
        return False
    return (
        method == "GET"
        and path == f"/api/resource/User/{user}"
    )


def _service_request_allowed(path, method):
    app_method = _app_method(path)
    if app_method:
        return (
            (method == "GET" and app_method in SERVICE_GET_METHODS)
            or (method == "POST" and app_method in SERVICE_POST_METHODS)
        )
    if method != "GET":
        return False
    if path == "/api/method/frappe.ping":
        return True
    if not path.startswith("/api/resource/"):
        return False

    resource_path = path[len("/api/resource/"):]
    doctype, separator, _name = resource_path.partition("/")
    return (
        doctype in SERVICE_RESOURCE_DOCTYPES
        and (not separator or bool(_name))
    )


def _app_method(path):
    prefix = "/api/method/crispy_haven.api."
    return path[len(prefix):] if path.startswith(prefix) else None


def _deny(reason):
    user = str(frappe.session.user or "").strip()
    roles = sorted(set(frappe.get_roles(user) or []))
    request = getattr(frappe, "request", None) or getattr(frappe.local, "request", None)
    frappe.log_error(
        title="Crispy Haven M5 API access denied",
        message=json.dumps(
            {
                "user": user,
                "roles": roles,
                "path": str(getattr(request, "path", "") or ""),
                "method": str(getattr(request, "method", "") or "").upper(),
                "reason": reason,
            },
            sort_keys=True,
            separators=(",", ":"),
        ),
    )
    frappe.throw(
        _("This Frappe API path is not authorized for the current M5 identity."),
        frappe.PermissionError,
    )
