import secrets

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from crispy_haven.role_setup import ensure_roles


CUSTOM_FIELDS = {
    "Sales Order": [
        {
            "fieldname": "custom_ch_client_ref",
            "label": "Crispy Haven Client Reference",
            "fieldtype": "Data",
            "unique": 1,
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_public_order_ref",
            "label": "Crispy Haven Public Order Reference",
            "fieldtype": "Data",
            "unique": 1,
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_order_type",
            "label": "Crispy Haven Order Type",
            "fieldtype": "Select",
            "options": "Dine-in\nTake-out",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_table_number",
            "label": "Crispy Haven Table Number",
            "fieldtype": "Data",
            "length": 3,
            "insert_after": "custom_ch_order_type",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_restaurant_status",
            "label": "Crispy Haven Order Status",
            "fieldtype": "Select",
            "options": "Awaiting Payment\nAwaiting Kitchen\nPreparing\nReady\nCompleted\nVoided\nExpired\nRejected",
            "default": "Awaiting Payment",
            "insert_after": "status",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_public_status_category",
            "label": "Crispy Haven Public Status Category",
            "fieldtype": "Data",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_public_status_version",
            "label": "Crispy Haven Public Status Version",
            "fieldtype": "Int",
            "default": "0",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_expires_at",
            "label": "Crispy Haven Payment Expiry",
            "fieldtype": "Datetime",
            "insert_after": "custom_ch_restaurant_status",
            "read_only": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_expires_at_utc",
            "label": "Crispy Haven Payment Expiry (UTC)",
            "fieldtype": "Data",
            "read_only": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_kitchen_accepted_at",
            "label": "Crispy Haven Kitchen Accepted At",
            "fieldtype": "Datetime",
            "insert_after": "custom_ch_expires_at",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_kitchen_accepted_by",
            "label": "Crispy Haven Kitchen Accepted By",
            "fieldtype": "Link",
            "options": "User",
            "insert_after": "custom_ch_kitchen_accepted_at",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_kitchen_rejected_at",
            "label": "Crispy Haven Kitchen Rejected At",
            "fieldtype": "Datetime",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_kitchen_rejected_by",
            "label": "Crispy Haven Kitchen Rejected By",
            "fieldtype": "Link",
            "options": "User",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_kitchen_rejection_reason",
            "label": "Crispy Haven Kitchen Rejection Reason",
            "fieldtype": "Small Text",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_sales_invoice",
            "label": "Crispy Haven Sales Invoice",
            "fieldtype": "Link",
            "options": "Sales Invoice",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_payment_attempt",
            "label": "Crispy Haven Payment Attempt",
            "fieldtype": "Link",
            "options": "Payment Attempt",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_stock_entry",
            "label": "Crispy Haven Kitchen Stock Entry",
            "fieldtype": "Link",
            "options": "Stock Entry",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_acceptance_operation_key",
            "label": "Crispy Haven Acceptance Operation Key",
            "fieldtype": "Data",
            "unique": 1,
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_acceptance_status",
            "label": "Crispy Haven Acceptance Status",
            "fieldtype": "Select",
            "options": "Not Started\nIn Progress\nOutcome Unknown\nCompleted",
            "default": "Not Started",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_material_issue_status",
            "label": "Crispy Haven Material Issue Status",
            "fieldtype": "Select",
            "options": "Not Started\nNot Required\nPending\nVerified\nOutcome Unknown",
            "default": "Not Started",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_sales_invoice_status",
            "label": "Crispy Haven Sales Invoice Status",
            "fieldtype": "Select",
            "options": "Not Started\nPending\nVerified\nOutcome Unknown",
            "default": "Not Started",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_acceptance_attempt_count",
            "label": "Crispy Haven Acceptance Replay Count",
            "fieldtype": "Int",
            "default": "0",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_demo_payment",
            "label": "Crispy Haven Demonstration Payment",
            "fieldtype": "Check",
            "default": "0",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
    ],
    "Sales Invoice": [
        {
            "fieldname": "custom_ch_discount_type",
            "label": "Crispy Haven Discount Type",
            "fieldtype": "Select",
            "options": "\nNONE\nSENIOR\nPWD",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_discount_id_number",
            "label": "Crispy Haven Discount ID Number",
            "fieldtype": "Data",
            "hidden": 1,
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_discount_id_verified",
            "label": "Crispy Haven Discount ID Verified",
            "fieldtype": "Check",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_discount_verified_by",
            "label": "Crispy Haven Discount ID Verified By",
            "fieldtype": "Link",
            "options": "User",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_discount_verified_at",
            "label": "Crispy Haven Discount ID Verified At",
            "fieldtype": "Datetime",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_gross_total",
            "label": "Crispy Haven Gross Total",
            "fieldtype": "Currency",
            "options": "currency",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_vat_exempt_sales",
            "label": "Crispy Haven VAT-Exempt Sales",
            "fieldtype": "Currency",
            "options": "currency",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_discount_amount",
            "label": "Crispy Haven Senior/PWD Discount Amount",
            "fieldtype": "Currency",
            "options": "currency",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_net_amount_payable",
            "label": "Crispy Haven Net Amount Payable",
            "fieldtype": "Currency",
            "options": "currency",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_sales_invoice_operation_key",
            "label": "Crispy Haven Sales Invoice Operation Key",
            "fieldtype": "Data",
            "unique": 1,
            "read_only": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_refund_operation_key",
            "label": "Crispy Haven Refund Operation Key",
            "fieldtype": "Data",
            "unique": 1,
            "read_only": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_refund_request_hash",
            "label": "Crispy Haven Refund Request Hash",
            "fieldtype": "Data",
            "read_only": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_demo_payment",
            "label": "Crispy Haven Demonstration Payment",
            "fieldtype": "Check",
            "default": "0",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
    ],
    "Payment Entry": [
        {
            "fieldname": "custom_ch_payment_attempt",
            "label": "Crispy Haven Payment Attempt",
            "fieldtype": "Link",
            "options": "Payment Attempt",
            "read_only": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_payment_operation_key",
            "label": "Crispy Haven Payment Operation Key",
            "fieldtype": "Data",
            "unique": 1,
            "read_only": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_demo_payment",
            "label": "Crispy Haven Demonstration Payment",
            "fieldtype": "Check",
            "default": "0",
            "read_only": 1,
            "allow_on_submit": 1,
            "no_copy": 1,
        },
    ],
    "Stock Entry": [
        {
            "fieldname": "custom_ch_sales_order",
            "label": "Crispy Haven Sales Order",
            "fieldtype": "Link",
            "options": "Sales Order",
            "unique": 1,
            "insert_after": "company",
            "read_only": 1,
            "no_copy": 1,
        },
        {
            "fieldname": "custom_ch_stock_operation_key",
            "label": "Crispy Haven Stock Operation Key",
            "fieldtype": "Data",
            "unique": 1,
            "read_only": 1,
            "no_copy": 1,
        },
    ],
    "Stock Entry Detail": [
        {
            "fieldname": "custom_ch_sales_order_item",
            "label": "Crispy Haven Sales Order Item",
            "fieldtype": "Link",
            "options": "Sales Order Item",
            "insert_after": "item_code",
            "read_only": 1,
            "no_copy": 1,
        },
    ],
}


def ensure_order_item_update_properties():
    properties = [
        ("Sales Order", "items"),
        ("Sales Order Item", "item_code"),
        ("Sales Order Item", "qty"),
        ("Sales Order Item", "rate"),
        ("Sales Order Item", "warehouse"),
    ]
    for doctype, fieldname in properties:
        filters = {
            "doctype_or_field": "DocField",
            "doc_type": doctype,
            "field_name": fieldname,
            "property": "allow_on_submit",
        }
        name = frappe.db.get_value("Property Setter", filters, "name")
        setter = frappe.get_doc("Property Setter", name) if name else frappe.new_doc("Property Setter")
        setter.update(
            {
                **filters,
                "property_type": "Check",
                "value": "1",
            }
        )
        if name:
            setter.save(ignore_permissions=True)
        else:
            setter.insert(ignore_permissions=True)


def ensure_foundation():
    create_custom_fields(CUSTOM_FIELDS, update=True)
    backfill_public_order_refs()
    ensure_order_item_update_properties()
    ensure_roles()

    if not frappe.db.get_single_value("Stock Settings", "enable_stock_reservation"):
        frappe.db.set_single_value("Stock Settings", "enable_stock_reservation", 1)


def backfill_public_order_refs():
    orders = frappe.get_all(
        "Sales Order",
        filters={
            "custom_ch_client_ref": ["is", "set"],
            "docstatus": 1,
            "custom_ch_restaurant_status": [
                "in",
                ["Awaiting Payment", "Awaiting Kitchen", "Preparing", "Ready"],
            ],
            "custom_ch_public_order_ref": ["is", "not set"],
        },
        fields=["name"],
    )
    for row in orders:
        public_ref = secrets.token_urlsafe(16)
        while frappe.db.exists(
            "Sales Order",
            {"custom_ch_public_order_ref": public_ref},
        ):
            public_ref = secrets.token_urlsafe(16)
        frappe.db.set_value(
            "Sales Order",
            row.name,
            "custom_ch_public_order_ref",
            public_ref,
            update_modified=False,
        )
