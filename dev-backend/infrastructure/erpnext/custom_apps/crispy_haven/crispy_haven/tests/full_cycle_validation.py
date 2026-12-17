"""Disposable, no-stock-seeding fixtures and verification for M5 full HTTP cycles."""

import hashlib
import json
import os
import re
import struct
import zlib
from datetime import datetime, timedelta, timezone

import frappe
from frappe.installer import update_site_config
from frappe.utils import flt

from crispy_haven import api
from crispy_haven.site_setup import configure_operational_site

COMPANY = api.COMPANY
WAREHOUSE = api.WAREHOUSE
ITEM_CODE = "M5-SYNTHETIC-NON-STOCK"
SERVICE_ROLE = "Crispy Haven Adapter Service"
PERMISSION_TYPES = (
    "read",
    "write",
    "create",
    "submit",
    "cancel",
    "delete",
    "amend",
    "report",
    "export",
    "import",
    "share",
    "print",
    "email",
)
FORBIDDEN_SERVICE_ROLES = {
    "Administrator",
    "System Manager",
    "Restaurant Admin / Manager",
    "Cashier",
    "Cashier User",
    "Kitchen Staff",
    "Kitchen Staff User",
}
PRICE = 125
DEMO_IMAGE_NAME = "m5-synthetic-non-stock.png"


def _png_chunk(chunk_type, data):
    payload = chunk_type + data
    return struct.pack(">I", len(data)) + payload + struct.pack(">I", zlib.crc32(payload) & 0xFFFFFFFF)


DEMO_IMAGE_BYTES = (
    b"\x89PNG\r\n\x1a\n"
    + _png_chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0))
    + _png_chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00\xff"))
    + _png_chunk(b"IEND", b"")
)


def prepare_full_cycle_fixtures(run_id):
    _assert_isolated(run_id)
    if frappe.db.count("Stock Entry", {"company": COMPANY}) or frappe.db.count(
        "Stock Ledger Entry", {"company": COMPANY}
    ):
        frappe.throw("The disposable target company must start without stock transactions.")

    if not frappe.db.exists("Company", COMPANY):
        frappe.get_doc({
            "doctype": "Company",
            "company_name": COMPANY,
            "abbr": "CH",
            "country": "Philippines",
            "default_currency": "PHP",
            "chart_of_accounts": "Standard",
        }).insert(ignore_permissions=True)
    company = frappe.get_doc("Company", COMPANY)
    if company.abbr != "CH" or company.default_currency != "PHP":
        frappe.throw("The disposable company conflicts with the required synthetic fixture.")

    price_list = frappe.get_doc("Price List", "Standard Selling")
    price_list.currency = "PHP"
    price_list.enabled = 1
    price_list.selling = 1
    price_list.save(ignore_permissions=True)
    configure_operational_site()
    _ensure_item_and_customer()
    item_image = _ensure_demo_image()
    _ensure_demo_accounts()
    cashier = _ensure_user(os.environ["M5_CASHIER_USER"], "Cashier", "M5_CASHIER_PASSWORD")
    kitchen = _ensure_user(os.environ["M5_KITCHEN_USER"], "Kitchen Staff", "M5_KITCHEN_PASSWORD")
    service = _ensure_service_user()
    cashier_payment_permissions = _effective_cashier_payment_permissions(cashier)
    cashier_order_permissions = _effective_cashier_order_permissions(cashier)
    kitchen_financial_permissions = _effective_kitchen_financial_permissions(kitchen)
    _assert_no_stock()
    frappe.db.commit()

    settings = {
        "crispy_haven_validation_run_id": run_id,
        "crispy_haven_demo_mode": True,
        "crispy_haven_demo_environment": "isolated",
        "crispy_haven_demo_payment_scenario": "success",
        "crispy_haven_demo_adapter_user": service,
        "crispy_haven_demo_capability_secret": os.environ["M5_DEMO_CAPABILITY_SECRET"],
    }
    for key, value in settings.items():
        update_site_config(key, value)
    frappe.conf.update(settings)
    frappe.clear_cache()
    effective_permissions = _effective_service_permissions(service)
    permission_matrix = _effective_permission_matrix(
        {
            "cashier": cashier,
            "kitchen": kitchen,
            "service": service,
        }
    )
    frappe.db.commit()
    _assert_no_stock()

    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "company": COMPANY,
        "warehouse": WAREHOUSE,
        "currency": company.default_currency,
        "timezone": frappe.utils.get_system_timezone(),
        "item_code": ITEM_CODE,
        "item_is_stock_item": False,
        "item_price": PRICE,
        "item_image": item_image,
        "item_image_payload": _image_payload_report(item_image),
        "cashier_user": cashier,
        "kitchen_user": kitchen,
        "adapter_service_user": service,
        "human_roles": {
            cashier: frappe.get_roles(cashier),
            kitchen: frappe.get_roles(kitchen),
        },
        "service_role": SERVICE_ROLE,
        "service_permissions": _service_permission_report(service),
        "effective_service_permissions": effective_permissions,
        "effective_permission_matrix": permission_matrix,
        "effective_cashier_payment_permissions": cashier_payment_permissions,
        "effective_cashier_order_permissions": cashier_order_permissions,
        "effective_kitchen_financial_permissions": kitchen_financial_permissions,
        "demo_mode": True,
        "demo_environment": "isolated",
        "demo_scenario": "success",
        "stock_seed_count": 0,
        "stock_state": _stock_report(),
    }
    print(frappe.as_json(report, indent=2))
    return report


def configure_demo_payment_failure_for_validation(run_id):
    _assert_isolated(run_id)
    if (
        not frappe.conf.get("crispy_haven_demo_mode")
        or frappe.conf.get("crispy_haven_demo_environment") != "isolated"
        or frappe.conf.get("crispy_haven_demo_payment_scenario") != "success"
    ):
        frappe.throw("The failure scenario requires the matching isolated success fixture.")
    setting = {"crispy_haven_demo_payment_scenario": "failure"}
    update_site_config("crispy_haven_demo_payment_scenario", "failure")
    frappe.conf.update(setting)
    frappe.clear_cache()
    frappe.db.commit()
    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "scenario": "failure",
    }
    print(frappe.as_json(report, indent=2))
    return report


def verify_full_cycle(run_id, sales_order, public_order_number, payment_attempt):
    _assert_isolated(run_id)
    order = frappe.get_doc("Sales Order", sales_order)
    attempt = frappe.get_doc("Payment Attempt", payment_attempt)
    invoice = frappe.get_doc("Sales Invoice", order.custom_ch_sales_invoice)
    kitchen_user = os.environ["M5_KITCHEN_USER"]
    original_invoice_owner = invoice.owner
    try:
        if original_invoice_owner != kitchen_user or not frappe.has_permission(
            "Sales Invoice",
            ptype="read",
            user=kitchen_user,
            doc=invoice,
        ):
            frappe.throw("Kitchen cannot read the Sales Invoice it owns.")
        invoice.owner = os.environ["M5_CASHIER_USER"]
        if frappe.has_permission(
            "Sales Invoice",
            ptype="read",
            user=kitchen_user,
            doc=invoice,
        ):
            frappe.throw("Kitchen can read a Sales Invoice owned by another user.")
    finally:
        invoice.owner = original_invoice_owner
    payment_entry = frappe.get_doc("Payment Entry", attempt.payment_entry)
    refund_idempotency_key = f"M5-{run_id}-FULL-REFUND-ORDER"
    refund_operation_key = hashlib.sha256(
        f"{order.name}|full-refund|{refund_idempotency_key}".encode("utf-8")
    ).hexdigest()
    refund_credit_note = api._find_sales_return_for_operation(refund_operation_key)
    if not refund_credit_note:
        frappe.throw("The completed order does not have its accepted full-refund credit note.")
    refund_payment_entry = api._find_payment_entry_for_operation(
        f"refund:{refund_operation_key}:payment"
    )
    if not refund_payment_entry:
        frappe.throw("The completed order does not have its accepted refund Payment Entry.")
    if order.custom_ch_public_order_ref != public_order_number:
        frappe.throw("The public reference does not match the Sales Order.")
    if order.custom_ch_restaurant_status != "Completed" or order.docstatus != 1:
        frappe.throw("The Sales Order did not reach Completed.")
    if order.custom_ch_material_issue_status != "Not Required" or order.custom_ch_stock_entry:
        frappe.throw("A non-stock order unexpectedly required or linked a Material Issue.")
    if not order.custom_ch_demo_payment or api._customer_payment_status(order) != "REFUNDED":
        frappe.throw("The order did not retain its completed simulated payment and verified full-refund state.")
    if attempt.sales_order != order.name or attempt.status != "Simulated" or not attempt.is_simulated:
        frappe.throw("The simulated Payment Attempt is not bound to the completed order.")
    if attempt.actor_user != os.environ["M5_CASHIER_USER"] or attempt.sales_invoice != invoice.name:
        frappe.throw("The Payment Attempt actor or invoice linkage is incorrect.")
    if payment_entry.docstatus != 1 or not payment_entry.custom_ch_demo_payment:
        frappe.throw("The simulated advance Payment Entry is not submitted and marked.")
    if payment_entry.paid_to != "Card Clearing - CH" or float(payment_entry.paid_amount) != 250:
        frappe.throw("The simulated advance did not use the approved Card clearing account and amount.")
    if invoice.docstatus != 1 or not invoice.custom_ch_demo_payment or float(invoice.outstanding_amount) != 0:
        frappe.throw("The simulated Sales Invoice is not submitted and fully reconciled.")
    allocations = [
        row for row in invoice.advances
        if row.reference_type == "Payment Entry" and row.reference_name == payment_entry.name
    ]
    if sum(float(row.allocated_amount) for row in allocations) != 250:
        frappe.throw("The submitted invoice does not contain the full advance allocation.")
    if not api._invoice_has_reconciled_advance(invoice, order.name):
        frappe.throw("The custom advance reconciliation verification did not pass.")
    refund_reason = "Synthetic isolated full-refund acceptance validation."
    expected_refund_hash = api._refund_request_fingerprint(
        order,
        invoice,
        attempt,
        refund_reason,
        os.environ["M5_CASHIER_USER"],
        True,
    )
    if (
        api._verify_full_refund_invoice(refund_credit_note, invoice)
        or refund_credit_note.custom_ch_refund_operation_key != refund_operation_key
        or refund_credit_note.custom_ch_refund_request_hash != expected_refund_hash
        or not refund_credit_note.custom_ch_demo_payment
        or refund_credit_note.remarks != api.SIMULATION_LABEL
        or api._verify_refund_payment_entry(
            refund_payment_entry,
            refund_credit_note,
            order,
            attempt,
            api._get_demo_payment_account(attempt.payment_method),
        )
        or flt(refund_credit_note.outstanding_amount, refund_credit_note.precision("outstanding_amount")) != 0
        or frappe.db.count(
            "Sales Invoice",
            {"return_against": invoice.name, "is_return": 1, "docstatus": 1},
        ) != 1
        or frappe.db.count(
            "Payment Entry",
            {"custom_ch_payment_operation_key": f"refund:{refund_operation_key}:payment"},
        ) != 1
    ):
        frappe.throw("The simulated full refund failed ERPNext credit-note or Payment Entry verification.")
    if frappe.db.count("Sales Order", {"custom_ch_client_ref": f"M5-{run_id}-ORDER"}) != 1:
        frappe.throw("Order creation replay produced a duplicate Sales Order.")
    if frappe.db.count("Payment Attempt", {"sales_order": order.name}) != 1:
        frappe.throw("Payment-attempt replay or mismatch produced a duplicate attempt.")
    if frappe.db.count("Sales Invoice", {"custom_ch_sales_invoice_operation_key": f"{order.name}:sales-invoice"}) != 1:
        frappe.throw("Kitchen acceptance replay produced a duplicate Sales Invoice.")
    tasks = frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": order.name},
        fields=["name", "is_required", "is_complete", "completed_by"],
    )
    if len(tasks) != 1 or not tasks[0].is_complete or tasks[0].completed_by != os.environ["M5_KITCHEN_USER"]:
        frappe.throw("The persistent Kitchen checklist did not complete with the synthetic Kitchen actor.")
    _assert_no_stock()

    events = []
    for comment in frappe.get_all(
        "Comment",
        filters={"reference_doctype": "Sales Order", "reference_name": order.name, "comment_type": "Info"},
        fields=["name", "content", "creation"],
        order_by="creation asc, name asc",
    ):
        try:
            record = json.loads(comment.content)
        except (TypeError, ValueError):
            continue
        if isinstance(record, dict) and record.get("event"):
            events.append(record)
    counts = {name: sum(event.get("event") == name for event in events) for name in (
        "order_created", "simulated_payment_resolved", "kitchen_accepted",
        "kitchen_checklist_updated", "ready", "completed", "refund_completed",
    )}
    if any(count != 1 for count in counts.values()):
        frappe.throw(f"Order audit event counts are not exactly once: {counts}")
    required_audit_fields = {
        "event",
        "details",
        "status",
        "actor_user",
        "correlation_id",
        "idempotency_key_hash",
        "effective_roles",
        "occurred_at_utc",
    }
    if any(not required_audit_fields.issubset(event) for event in events):
        frappe.throw("A business audit event is missing required correlation, idempotency, or role fields.")
    if any(event["correlation_id"] != order.custom_ch_public_order_ref for event in events):
        frappe.throw("A business audit event has an incorrect correlation identifier.")
    if any(
        not isinstance(event["effective_roles"], list) or not event["effective_roles"]
        for event in events
    ):
        frappe.throw("A business audit event has no effective-role evidence.")
    report = {
        "run_id": run_id,
        "sales_order": order.name,
        "public_order_number": order.custom_ch_public_order_ref,
        "order_status": order.custom_ch_restaurant_status,
        "customer_payment_status": api._customer_payment_status(order),
        "material_issue_status": order.custom_ch_material_issue_status,
        "material_issue": None,
        "payment_attempt": attempt.name,
        "payment_attempt_status": attempt.status,
        "payment_entry": payment_entry.name,
        "payment_entry_docstatus": payment_entry.docstatus,
        "payment_entry_paid_to": payment_entry.paid_to,
        "payment_entry_amount": float(payment_entry.paid_amount),
        "refund_credit_note": refund_credit_note.name,
        "refund_credit_note_amount": float(refund_credit_note.grand_total),
        "refund_credit_note_outstanding": float(refund_credit_note.outstanding_amount),
        "refund_payment_entry": refund_payment_entry.name,
        "refund_payment_entry_type": refund_payment_entry.payment_type,
        "refund_payment_entry_amount": float(refund_payment_entry.paid_amount),
        "refund_idempotency_key_hash": hashlib.sha256(
            refund_idempotency_key.encode("utf-8")
        ).hexdigest(),
        "refund_audit_events": counts["refund_completed"],
        "refund_is_simulated": bool(refund_credit_note.custom_ch_demo_payment),
        "sales_invoice": invoice.name,
        "sales_invoice_docstatus": invoice.docstatus,
        "invoice_grand_total": float(invoice.grand_total),
        "invoice_outstanding_amount": float(invoice.outstanding_amount),
        "invoice_advance_allocations": [
            {"payment_entry": row.reference_name, "allocated_amount": float(row.allocated_amount)}
            for row in allocations
        ],
        "is_simulated": True,
        "simulation_label": api.SIMULATION_LABEL,
        "checklists": [dict(row) for row in tasks],
        "audit_event_counts": counts,
        "audit_events": events,
        "audit_field_evidence": {
            "required_fields": sorted(required_audit_fields),
            "event_count": len(events),
            "all_events_have_required_fields": True,
            "all_events_have_correlation": True,
            "all_events_have_effective_roles": True,
        },
        "stock_state": _stock_report(),
    }
    print(frappe.as_json(report, indent=2))
    return report


def diagnose_order_after_failure(run_id, sales_order):
    _assert_isolated(run_id)
    order = frappe.get_doc("Sales Order", sales_order)
    attempt = (
        frappe.get_doc("Payment Attempt", order.custom_ch_payment_attempt)
        if order.custom_ch_payment_attempt
        else None
    )
    invoice = (
        frappe.get_doc("Sales Invoice", order.custom_ch_sales_invoice)
        if order.custom_ch_sales_invoice
        else None
    )
    refund_operation_key = hashlib.sha256(
        f"{order.name}|full-refund|M5-{run_id}-FULL-REFUND-ORDER".encode("utf-8")
    ).hexdigest()
    credit_note = api._find_sales_return_for_operation(refund_operation_key)
    refund_payment = api._find_payment_entry_for_operation(
        f"refund:{refund_operation_key}:payment"
    )
    refund_rows = (
        frappe.get_all(
            "Sales Invoice",
            filters={"return_against": invoice.name, "is_return": 1},
            fields=["name", "docstatus", "custom_ch_refund_operation_key"],
            limit_page_length=2,
        )
        if invoice
        else []
    )
    refund_account = (
        api._get_demo_payment_account(attempt.payment_method)
        if attempt and attempt.is_simulated
        else api._get_payment_account(attempt.payment_method)
        if attempt
        else None
    )
    rows = frappe.get_all(
        "Comment",
        filters={
            "reference_doctype": "Sales Order",
            "reference_name": order.name,
            "comment_type": "Info",
        },
        fields=["content", "creation"],
        order_by="creation desc",
        limit_page_length=20,
    )
    events = []
    for row in rows:
        try:
            event = json.loads(row.content)
        except (TypeError, ValueError):
            continue
        if isinstance(event, dict) and event.get("event") == "kitchen_acceptance_outcome_unknown":
            events.append({"creation": row.creation, **event})
    report = {
        "run_id": run_id,
        "sales_order": order.name,
        "acceptance_status": order.custom_ch_acceptance_status,
        "sales_invoice_status": order.custom_ch_sales_invoice_status,
        "material_issue_status": order.custom_ch_material_issue_status,
        "sales_invoice": order.custom_ch_sales_invoice,
        "simulated_payment": bool(order.custom_ch_demo_payment),
        "customer_payment_status": api._customer_payment_status(order),
        "payment_attempt_status": attempt.status if attempt else None,
        "payment_attempt_is_simulated": bool(attempt.is_simulated) if attempt else None,
        "invoice_outstanding": invoice.outstanding_amount if invoice else None,
        "invoice_has_reconciled_advance": (
            api._invoice_has_reconciled_advance(invoice, order.name) if invoice else None
        ),
        "refund_credit_note": credit_note.name if credit_note else None,
        "refund_credit_note_docstatus": credit_note.docstatus if credit_note else None,
        "refund_credit_note_operation_key": (
            credit_note.custom_ch_refund_operation_key if credit_note else None
        ),
        "refund_credit_note_outstanding": (
            credit_note.outstanding_amount if credit_note else None
        ),
        "refund_credit_note_error": (
            api._verify_full_refund_invoice(credit_note, invoice)
            if credit_note and invoice
            else None
        ),
        "refund_rows": [dict(row) for row in refund_rows],
        "refund_payment_entry": refund_payment.name if refund_payment else None,
        "refund_payment_error": (
            api._verify_refund_payment_entry(
                refund_payment, credit_note, order, attempt, refund_account
            )
            if refund_payment and credit_note and attempt
            else None
        ),
        "diagnostic_events": events,
    }
    print(frappe.as_json(report, indent=2))
    return report


def verify_additional_cases(run_id):
    _assert_isolated(run_id)
    modified = _case_order(run_id, "MODIFY")
    if (
        modified.docstatus != 2
        or modified.custom_ch_restaurant_status != "Voided"
        or float(modified.grand_total) != 250
        or len(modified.items) != 1
        or float(modified.items[0].qty) != 2
        or modified.items[0].reserve_stock
        or modified.items[0].is_stock_item
    ):
        frappe.throw("The modified non-stock/unpaid-void case is not authoritative.")
    modified_events = _case_event_counts(modified, ("modified", "voided"))
    if modified_events != {"modified": 1, "voided": 1}:
        frappe.throw(f"Modification/replay/void audit counts are wrong: {modified_events}")
    if frappe.db.count("Payment Attempt", {"sales_order": modified.name}):
        frappe.throw("An unpaid modification/void case unexpectedly has a Payment Attempt.")

    offline = _case_order(run_id, "OFFLINE")
    operation_id = f"M5-{run_id}-OFFLINE-OP"
    operations = frappe.get_all(
        "Offline Operation",
        filters={"operation_id": operation_id},
        fields=["name", "status", "sales_order", "operation_type"],
        limit_page_length=2,
    )
    if (
        len(operations) != 1
        or operations[0].status != "Committed"
        or operations[0].sales_order != offline.name
        or operations[0].operation_type != "create"
        or frappe.db.exists("Offline Operation", {"operation_id": f"M5-{run_id}-OFFLINE-EDIT"})
    ):
        frappe.throw("Offline create/replay/deferred-edit persistence is incorrect.")

    cancelled = _case_order(run_id, "EWALLET-CANCEL")
    cancelled_attempt = _case_attempt(cancelled)
    if (
        cancelled.docstatus != 2
        or cancelled.custom_ch_restaurant_status != "Voided"
        or cancelled_attempt.status != "Cancelled"
        or cancelled_attempt.payment_entry
        or not cancelled_attempt.is_simulated
    ):
        frappe.throw("Cancelled E-Wallet attempt created accounting or did not remain cancelled.")

    payment_failures = {}
    for suffix, payment_method, result in (
        ("CARD-FAILURE", "Card", "CARD_SIMULATED_FAILURE"),
        ("EWALLET-FAILURE", "E-Wallet", "FAILURE"),
    ):
        failed_order = _case_order(run_id, suffix)
        failed_attempt = _case_attempt(failed_order)
        payment_entry_count = frappe.db.count(
            "Payment Entry",
            {"custom_ch_payment_attempt": failed_attempt.name},
        )
        invoice_item_count = frappe.db.count(
            "Sales Invoice Item",
            {"sales_order": failed_order.name},
        )
        failure_events = _case_event_counts(
            failed_order,
            ("simulated_payment_failed", "simulated_payment_resolved"),
        )
        if (
            failed_order.docstatus != 1
            or failed_order.custom_ch_restaurant_status != "Awaiting Payment"
            or failed_order.custom_ch_payment_attempt != failed_attempt.name
            or failed_order.custom_ch_sales_invoice
            or failed_order.custom_ch_stock_entry
            or failed_attempt.status != "Failed"
            or not failed_attempt.is_simulated
            or failed_attempt.payment_method != payment_method
            or failed_attempt.demo_result != result
            or failed_attempt.failure_reason != "SIMULATED_DEMO_FAILURE"
            or failed_attempt.payment_entry
            or payment_entry_count
            or invoice_item_count
            or failure_events != {
                "simulated_payment_failed": 1,
                "simulated_payment_resolved": 0,
            }
        ):
            frappe.throw(
                f"The isolated {payment_method} failure created financial state or was not audited exactly once: "
                + frappe.as_json({
                    "order": failed_order.name,
                    "order_status": failed_order.custom_ch_restaurant_status,
                    "attempt": failed_attempt.name,
                    "attempt_status": failed_attempt.status,
                    "attempt_result": failed_attempt.demo_result,
                    "payment_entry": failed_attempt.payment_entry,
                    "payment_entries": payment_entry_count,
                    "sales_invoice_items": invoice_item_count,
                    "events": failure_events,
                })
            )
        payment_failures[payment_method.lower().replace("-", "_")] = {
            "sales_order": failed_order.name,
            "payment_attempt": failed_attempt.name,
            "result": failed_attempt.demo_result,
            "status": failed_attempt.status,
            "payment_entries": payment_entry_count,
            "sales_invoice_items": invoice_item_count,
            "events": failure_events,
        }

    ewallet = _case_order(run_id, "EWALLET")
    ewallet_attempt = _case_attempt(ewallet)
    ewallet_entry = frappe.get_doc("Payment Entry", ewallet_attempt.payment_entry)
    ewallet_invoice = frappe.get_doc("Sales Invoice", ewallet.custom_ch_sales_invoice)
    if (
        ewallet.docstatus != 1
        or ewallet.custom_ch_restaurant_status != "Preparing"
        or ewallet_attempt.status != "Simulated"
        or not ewallet_attempt.is_simulated
        or ewallet_entry.docstatus != 1
        or not ewallet_entry.custom_ch_demo_payment
        or ewallet_entry.paid_to != "E-Wallet Clearing - CH"
        or float(ewallet_entry.paid_amount) != 125
        or ewallet_invoice.docstatus != 1
        or not ewallet_invoice.custom_ch_demo_payment
        or float(ewallet_invoice.outstanding_amount) != 0
        or ewallet.custom_ch_material_issue_status != "Not Required"
        or ewallet.custom_ch_stock_entry
    ):
        frappe.throw("The E-Wallet success/invoice case is not authoritative and simulated.")
    if not api._invoice_has_reconciled_advance(ewallet_invoice, ewallet.name):
        frappe.throw("The E-Wallet invoice does not have a reconciled advance.")
    if _case_event_counts(ewallet, ("simulated_payment_resolved", "kitchen_accepted", "kitchen_rejected")) != {
        "simulated_payment_resolved": 1, "kitchen_accepted": 1, "kitchen_rejected": 0,
    }:
        frappe.throw("E-Wallet success audit behavior is incorrect.")

    ewallet_rejection = _verify_paid_rejection(
        run_id,
        "EWALLET-REJECT",
        "Kitchen could not safely prepare the paid order.",
        "E-Wallet",
        True,
    )

    expired = _case_order(run_id, "EWALLET-EXPIRED")
    expired_attempt = _case_attempt(expired)
    expired_payment_entries = frappe.db.count(
        "Payment Entry",
        {"custom_ch_payment_attempt": expired_attempt.name},
    )
    expired_event_counts = _case_event_counts(
        expired,
        ("demo_payment_expired", "simulated_payment_resolved"),
    )
    if (
        expired.docstatus != 1
        or expired.custom_ch_restaurant_status != "Awaiting Payment"
        or expired.custom_ch_sales_invoice
        or expired_attempt.status != "Expired"
        or not expired_attempt.is_simulated
        or expired_attempt.demo_capability_hash
        or expired_attempt.payment_entry
        or expired_payment_entries
        or expired_event_counts != {"demo_payment_expired": 1, "simulated_payment_resolved": 0}
    ):
        frappe.throw(
            "Expired E-Wallet result created financial state or was not audited: "
            + frappe.as_json({
                "sales_order_docstatus": expired.docstatus,
                "order_status": expired.custom_ch_restaurant_status,
                "sales_invoice": expired.custom_ch_sales_invoice,
                "attempt_status": expired_attempt.status,
                "attempt_is_simulated": expired_attempt.is_simulated,
                "capability_hash_present": bool(expired_attempt.demo_capability_hash),
                "attempt_payment_entry": expired_attempt.payment_entry,
                "payment_entries_for_attempt": expired_payment_entries,
                "events": expired_event_counts,
            })
        )

    persistence = _case_order(run_id, "CHECKLIST-PERSISTENCE")
    persistence_attempt = _case_attempt(persistence)
    persistence_invoice = (
        frappe.get_doc("Sales Invoice", persistence.custom_ch_sales_invoice)
        if persistence.custom_ch_sales_invoice
        else None
    )
    persistence_invoice_reconciled = bool(
        persistence_invoice
        and persistence_invoice.docstatus == 1
        and float(persistence_invoice.outstanding_amount) == 0
        and api._invoice_has_reconciled_advance(persistence_invoice, persistence.name)
    )
    if (
        persistence.docstatus != 1
        or persistence.custom_ch_restaurant_status != "Preparing"
        or persistence.custom_ch_payment_attempt != persistence_attempt.name
        or persistence_attempt.status != "Confirmed"
        or persistence_attempt.payment_method != "Cash"
        or not persistence_attempt.payment_entry
        or not persistence_invoice_reconciled
        or persistence.custom_ch_stock_entry
    ):
        frappe.throw(
            "Checklist persistence fixture is not a reconciled paid, Preparing, no-stock order: "
            + frappe.as_json({
                "sales_order_docstatus": persistence.docstatus,
                "order_status": persistence.custom_ch_restaurant_status,
                "order_attempt": persistence.custom_ch_payment_attempt,
                "attempt": persistence_attempt.name,
                "attempt_status": persistence_attempt.status,
                "payment_method": persistence_attempt.payment_method,
                "payment_entry": persistence_attempt.payment_entry,
                "sales_invoice": persistence.custom_ch_sales_invoice,
                "invoice_docstatus": persistence_invoice.docstatus if persistence_invoice else None,
                "invoice_outstanding": persistence_invoice.outstanding_amount if persistence_invoice else None,
                "invoice_reconciled": persistence_invoice_reconciled,
                "stock_entry": persistence.custom_ch_stock_entry,
            })
        )

    cash = _case_order(run_id, "CASH")
    cash_attempt = _case_attempt(cash)
    cash_entry = frappe.get_doc("Payment Entry", cash_attempt.payment_entry)
    if (
        cash.docstatus != 1
        or cash.custom_ch_restaurant_status != "Rejected"
        or cash_attempt.status != "Confirmed"
        or cash_attempt.is_simulated
        or cash_entry.docstatus != 1
        or cash_entry.custom_ch_demo_payment
        or cash_entry.mode_of_payment != "Cash"
        or float(cash_entry.paid_amount) != 125
        or float(cash_attempt.cash_tendered) != 200
        or float(cash_attempt.change_due) != 75
        or cash.custom_ch_sales_invoice
        or _case_event_counts(cash, ("voided",)) != {"voided": 0}
        or api._payment_entry_sales_order_allocation(cash_entry.name, cash.name) != 125
    ):
        frappe.throw("Cash advance/replay or paid-void fail-closed behavior is incorrect.")

    cash_rejection = _verify_paid_rejection(
        run_id,
        "CASH",
        "Kitchen cannot prepare the paid Cash order.",
        "Cash",
        False,
    )

    concurrent = _case_order(run_id, "CONCURRENT")
    if frappe.db.count("Sales Order", {"custom_ch_client_ref": f"M5-{run_id}-CONCURRENT"}) != 1:
        frappe.throw("Concurrent creation/retry produced duplicate Sales Orders.")

    _assert_no_stock()
    report = {
        "run_id": run_id,
        "modified_voided_order": modified.name,
        "modified_event_counts": modified_events,
        "offline_order": offline.name,
        "offline_operation": operations[0].name,
        "cancelled_ewallet_attempt": cancelled_attempt.name,
        "payment_failures": payment_failures,
        "ewallet_order": ewallet.name,
        "ewallet_payment_entry": ewallet_entry.name,
        "ewallet_invoice": ewallet_invoice.name,
        "expired_ewallet_attempt": expired_attempt.name,
        "checklist_persistence_order": persistence.name,
        "checklist_persistence_attempt": persistence_attempt.name,
        "checklist_persistence_invoice": persistence_invoice.name,
        "cash_order": cash.name,
        "cash_payment_entry": cash_entry.name,
        "paid_ewallet_rejection": ewallet_rejection,
        "paid_cash_rejection": cash_rejection,
        "concurrent_order": concurrent.name,
        "paid_rejection": "REJECTED_WITH_ADVANCES_PRESERVED_FOR_MANUAL_RECONCILIATION",
        "paid_void": "BLOCKED_FOR_MANUAL_RECONCILIATION",
        "stock_state": _stock_report(),
    }
    print(frappe.as_json(report, indent=2))
    return report


def expire_demo_attempt_for_validation(run_id, payment_attempt):
    _assert_isolated(run_id)
    attempt = frappe.get_doc("Payment Attempt", payment_attempt)
    order = frappe.get_doc("Sales Order", attempt.sales_order)
    if (
        order.custom_ch_client_ref != f"M5-{run_id}-EWALLET-EXPIRED"
        or attempt.status != "Pending"
        or attempt.payment_method != "E-Wallet"
        or not attempt.is_simulated
        or attempt.payment_entry
        or api._demo_attempt_expired(attempt)
    ):
        frappe.throw("Refusing to expire a non-pending run-scoped synthetic E-Wallet attempt.")
    expires_at = api._utc_now_naive() - timedelta(seconds=1)
    frappe.db.set_value(
        "Payment Attempt",
        attempt.name,
        "demo_expires_at_utc",
        expires_at,
        update_modified=False,
    )
    frappe.db.commit()
    print(f"Prepared run-scoped synthetic attempt {attempt.name} for expiry validation.")


def probe_audit_comment_access(run_id, sales_order, actors):
    """Probe audit Comment integrity with run-scoped synthetic records."""
    _assert_isolated(run_id)
    expected_actors = {
        "cashier": f"m5-cashier-{run_id}@example.test",
        "kitchen": f"m5-kitchen-{run_id}@example.test",
        "service": f"m5-adapter-{run_id}@example.test",
    }
    if actors != expected_actors:
        frappe.throw("Audit probe actors must be the exact run-scoped fixture identities.")

    order = frappe.get_doc("Sales Order", sales_order)
    if not str(order.get("custom_ch_client_ref") or "").startswith(f"M5-{run_id}-"):
        frappe.throw("Audit probe requires a Sales Order created by this disposable run.")

    observations = []
    for role, actor_user in expected_actors.items():
        if not frappe.db.exists("User", actor_user):
            frappe.throw(f"Missing run-scoped audit probe identity for {role}.")

        probe_id = f"M5-AUDIT-PROBE-{run_id}-{role}"
        frappe.set_user("Administrator")
        comment = frappe.get_doc(
            {
                "doctype": "Comment",
                "comment_type": "Info",
                "reference_doctype": "Sales Order",
                "reference_name": sales_order,
                "content": frappe.as_json(
                    {
                        "event": "audit_integrity_probe",
                        "details": {"probe_id": probe_id},
                        "status": order.get("custom_ch_restaurant_status"),
                        "actor_user": "Administrator",
                        "occurred_at_utc": api._to_utc_iso(datetime.now(timezone.utc)),
                    }
                ),
            }
        ).insert(ignore_permissions=True)

        frappe.set_user(actor_user)
        try:
            comment.check_permission("read")
            read_allowed = True
        except frappe.PermissionError:
            read_allowed = False

        changed_content = frappe.as_json(
            {"event": "audit_integrity_probe_tampered", "details": {"probe_id": probe_id}}
        )
        try:
            comment.content = changed_content
            comment.save(ignore_permissions=True)
            edit_allowed = True
        except frappe.PermissionError:
            edit_allowed = False

        frappe.set_user("Administrator")
        persisted_content = frappe.db.get_value("Comment", comment.name, "content")
        edit_persisted = persisted_content == changed_content

        frappe.set_user(actor_user)
        try:
            frappe.delete_doc(
                "Comment",
                comment.name,
                force=True,
                ignore_permissions=True,
            )
            delete_allowed = True
        except frappe.PermissionError:
            delete_allowed = False

        frappe.set_user("Administrator")
        exists_after_delete = bool(frappe.db.exists("Comment", comment.name))
        integrity_preserved = (
            not edit_allowed
            and not edit_persisted
            and not delete_allowed
            and exists_after_delete
        )
        if not integrity_preserved:
            frappe.throw(f"Audit Comment integrity probe failed for {role}.")
        observations.append(
            {
                "role": role,
                "actor_user": actor_user,
                "effective_roles": frappe.get_roles(actor_user),
                "read_allowed": read_allowed,
                "edit_allowed": edit_allowed,
                "edit_persisted": edit_persisted,
                "delete_allowed": delete_allowed,
                "exists_after_delete_attempt": exists_after_delete,
                "permission_bypass_attempted": True,
                "integrity_preserved": integrity_preserved,
            }
        )

    return {
        "run_id": run_id,
        "site": frappe.local.site,
        "sales_order": sales_order,
        "probe_completed": True,
        "synthetic_only": True,
        "observations": observations,
    }


def _case_order(run_id, suffix):
    client_ref = f"M5-{run_id}-{suffix}"
    rows = frappe.get_all(
        "Sales Order",
        filters={"custom_ch_client_ref": client_ref},
        fields=["name"],
        limit_page_length=2,
    )
    if len(rows) != 1:
        frappe.throw(f"Expected exactly one Sales Order for {client_ref}; found {len(rows)}.")
    return frappe.get_doc("Sales Order", rows[0].name)


def _case_attempt(order):
    rows = frappe.get_all(
        "Payment Attempt",
        filters={"sales_order": order.name},
        fields=["name"],
        limit_page_length=2,
    )
    if len(rows) != 1:
        frappe.throw(f"Expected exactly one Payment Attempt for {order.name}; found {len(rows)}.")
    return frappe.get_doc("Payment Attempt", rows[0].name)


def _verify_paid_rejection(run_id, suffix, reason, expected_method, expected_simulated):
    order = _case_order(run_id, suffix)
    attempt = _case_attempt(order)
    payment_entry = frappe.get_doc("Payment Entry", attempt.payment_entry)
    invoice_items = frappe.get_all(
        "Sales Invoice Item",
        filters={"sales_order": order.name},
        fields=["parent"],
        limit_page_length=2,
    )
    payment_entries = frappe.db.count(
        "Payment Entry",
        {"custom_ch_payment_attempt": attempt.name},
    )
    comments = frappe.get_all(
        "Comment",
        filters={
            "reference_doctype": "Sales Order",
            "reference_name": order.name,
            "comment_type": "Info",
        },
        fields=["content"],
    )
    rejection_events = []
    for comment in comments:
        try:
            event = json.loads(comment.content)
        except (TypeError, ValueError):
            continue
        if isinstance(event, dict) and event.get("event") == "kitchen_rejected":
            rejection_events.append(event)

    details = rejection_events[0].get("details", {}) if len(rejection_events) == 1 else {}
    if (
        order.docstatus != 1
        or order.custom_ch_restaurant_status != "Rejected"
        or order.custom_ch_kitchen_rejection_reason != reason
        or order.custom_ch_sales_invoice
        or order.custom_ch_stock_entry
        or invoice_items
        or attempt.sales_order != order.name
        or attempt.status != ("Simulated" if expected_simulated else "Confirmed")
        or bool(attempt.is_simulated) != expected_simulated
        or not attempt.payment_entry
        or payment_entry.docstatus != 1
        or payment_entry.payment_type != "Receive"
        or payment_entry.mode_of_payment != expected_method
        or bool(payment_entry.custom_ch_demo_payment) != expected_simulated
        or float(payment_entry.paid_amount) != PRICE
        or api._payment_entry_sales_order_allocation(payment_entry.name, order.name) != PRICE
        or payment_entries != 1
        or len(rejection_events) != 1
        or rejection_events[0].get("status") != "Rejected"
        or rejection_events[0].get("actor_user") != os.environ["M5_KITCHEN_USER"]
        or details.get("reason") != reason
        or float(details.get("submitted_advance_amount", 0)) != PRICE
        or details.get("payment_reconciliation_required") is not True
        or _case_event_counts(
            order,
            ("kitchen_accepted", "kitchen_rejected", "ready", "completed"),
        ) != {
            "kitchen_accepted": 0,
            "kitchen_rejected": 1,
            "ready": 0,
            "completed": 0,
        }
    ):
        frappe.throw(
            f"Paid rejection did not preserve the submitted advance or fail closed: "
            f"{suffix} {frappe.as_json({
                'sales_order': order.name,
                'docstatus': order.docstatus,
                'status': order.custom_ch_restaurant_status,
                'sales_invoice': order.custom_ch_sales_invoice,
                'invoice_items': invoice_items,
                'attempt_status': attempt.status,
                'payment_entry': payment_entry.name,
                'payment_entry_docstatus': payment_entry.docstatus,
                'payment_entry_amount': payment_entry.paid_amount,
                'payment_entries_for_attempt': payment_entries,
                'rejection_events': rejection_events,
            })}"
        )
    return {
        "sales_order": order.name,
        "payment_attempt": attempt.name,
        "payment_entry": payment_entry.name,
        "payment_entry_amount": float(payment_entry.paid_amount),
        "rejection_reason": reason,
        "reconciliation_required": details["payment_reconciliation_required"],
    }


def _case_event_counts(order, names):
    events = []
    for comment in frappe.get_all(
        "Comment",
        filters={"reference_doctype": "Sales Order", "reference_name": order.name, "comment_type": "Info"},
        fields=["content"],
    ):
        try:
            record = json.loads(comment.content)
        except (TypeError, ValueError):
            continue
        if isinstance(record, dict):
            events.append(record.get("event"))
    return {name: events.count(name) for name in names}


def _ensure_item_and_customer():
    if not frappe.db.exists("Item Group", "SIDES & SNACKS"):
        frappe.get_doc({
            "doctype": "Item Group", "item_group_name": "SIDES & SNACKS",
            "parent_item_group": "All Item Groups", "is_group": 0,
        }).insert(ignore_permissions=True)
    if not frappe.db.exists("Item", ITEM_CODE):
        frappe.get_doc({
            "doctype": "Item", "item_code": ITEM_CODE,
            "item_name": "M5 Synthetic Non-Stock Meal", "item_group": "SIDES & SNACKS",
            "stock_uom": "Nos", "is_stock_item": 0, "is_sales_item": 1,
            "standard_rate": PRICE, "description": "Synthetic disposable M5 fixture; no stock seeding.",
        }).insert(ignore_permissions=True)
    if not frappe.db.exists("Item Price", {"item_code": ITEM_CODE, "price_list": "Standard Selling"}):
        frappe.get_doc({
            "doctype": "Item Price", "item_code": ITEM_CODE, "price_list": "Standard Selling",
            "price_list_rate": PRICE, "currency": "PHP", "selling": 1, "buying": 0, "uom": "Nos",
        }).insert(ignore_permissions=True)
    if not frappe.db.exists("Customer", api.CUSTOMER):
        frappe.get_doc({
            "doctype": "Customer", "customer_name": api.CUSTOMER,
            "customer_type": "Individual", "customer_group": "Individual",
            "territory": "Rest Of The World",
        }).insert(ignore_permissions=True)


def _ensure_demo_image():
    file_url = f"/files/{DEMO_IMAGE_NAME}"
    file_path = frappe.get_site_path("public", "files", DEMO_IMAGE_NAME)
    os.makedirs(os.path.dirname(file_path), exist_ok=True)
    if os.path.exists(file_path):
        with open(file_path, "rb") as image_file:
            existing_content = image_file.read()
        if existing_content != DEMO_IMAGE_BYTES:
            frappe.throw("The synthetic PNG path contains unexpected bytes.")
    else:
        with open(file_path, "wb") as image_file:
            image_file.write(DEMO_IMAGE_BYTES)
    if frappe.db.get_value("Item", ITEM_CODE, "image") != file_url:
        frappe.db.set_value("Item", ITEM_CODE, "image", file_url)
    return file_url


def _image_payload_report(file_url):
    if not file_url.startswith("/files/"):
        frappe.throw("The synthetic menu image must be a public local file.")
    file_name = os.path.basename(file_url)
    if not file_name or file_name in {".", ".."}:
        frappe.throw("The synthetic menu image path is invalid.")
    file_path = frappe.get_site_path("public", "files", file_name)
    with open(file_path, "rb") as image_file:
        content = image_file.read()
    if content != DEMO_IMAGE_BYTES:
        frappe.throw("Frappe did not preserve the synthetic PNG bytes.")
    return {
        "byte_length": len(content),
        "prefix_hex": content[:16].hex(),
        "sha256": hashlib.sha256(content).hexdigest(),
        "expected_byte_length": len(DEMO_IMAGE_BYTES),
        "expected_sha256": hashlib.sha256(DEMO_IMAGE_BYTES).hexdigest(),
    }


def _ensure_demo_accounts():
    for method in ("Card", "E-Wallet"):
        account_name = f"{method} Clearing - CH"
        if not frappe.db.exists("Account", account_name):
            frappe.get_doc({
                "doctype": "Account", "account_name": f"{method} Clearing",
                "company": COMPANY, "parent_account": "Bank Accounts - CH",
                "account_type": "Bank", "is_group": 0,
            }).insert(ignore_permissions=True)
        if not frappe.db.exists("Mode of Payment", method):
            frappe.get_doc({"doctype": "Mode of Payment", "mode_of_payment": method, "type": "Bank", "enabled": 1}).insert(ignore_permissions=True)
        mode = frappe.get_doc("Mode of Payment", method)
        mode.type = "Bank"
        mode.enabled = 1
        mode.accounts = []
        mode.append("accounts", {"company": COMPANY, "default_account": account_name})
        mode.save(ignore_permissions=True)


def _ensure_user(email, role, password_variable):
    if not re.fullmatch(r"m5-(cashier|kitchen)-[a-f0-9]{10}@example\.test", email):
        frappe.throw("Unexpected synthetic human identity.")
    if frappe.db.exists("User", email):
        user = frappe.get_doc("User", email)
    else:
        user = frappe.get_doc({
            "doctype": "User", "email": email, "first_name": email.split("@")[0],
            "user_type": "System User", "enabled": 1, "send_welcome_email": 0,
            "new_password": os.environ[password_variable], "roles": [{"role": role}],
        }).insert(ignore_permissions=True)
    if not user.enabled or role not in frappe.get_roles(email):
        frappe.throw(f"Synthetic user {email} is not enabled with role {role}.")
    forbidden = {"Administrator", "System Manager", "Restaurant Admin / Manager"}.intersection(frappe.get_roles(email))
    if forbidden:
        frappe.throw(f"Synthetic user has forbidden roles: {sorted(forbidden)}")
    _ensure_docperm("Sales Order", role, read=1)
    if role == "Cashier":
        _ensure_docperm("Comment", role, read=1)
    return email


def _ensure_service_user():
    email = os.environ["M5_SERVICE_USER"]
    api_key = os.environ["M5_SERVICE_API_KEY"]
    api_secret = os.environ["M5_SERVICE_API_SECRET"]
    if not re.fullmatch(r"m5-adapter-[a-f0-9]{10}@example\.test", email):
        frappe.throw("Unexpected synthetic Adapter identity.")
    if not frappe.db.exists("Role", SERVICE_ROLE):
        frappe.get_doc({"doctype": "Role", "role_name": SERVICE_ROLE, "is_custom": 1, "desk_access": 0}).insert(ignore_permissions=True)
    if frappe.db.exists("User", email):
        user = frappe.get_doc("User", email)
        if user.api_key != api_key:
            user.api_key = api_key
            user.api_secret = api_secret
            user.save(ignore_permissions=True)
    else:
        user = frappe.get_doc({
            "doctype": "User", "email": email, "first_name": "M5 Adapter Service",
            "user_type": "System User", "enabled": 1, "send_welcome_email": 0,
            "api_key": api_key, "api_secret": api_secret,
            "roles": [{"role": SERVICE_ROLE}],
        }).insert(ignore_permissions=True)
    roles = set(frappe.get_roles(email) or [])
    if not user.enabled or SERVICE_ROLE not in roles:
        frappe.throw("The synthetic Adapter identity must be enabled with its dedicated service role.")
    forbidden = FORBIDDEN_SERVICE_ROLES.intersection(roles)
    if forbidden:
        frappe.throw(f"The synthetic Adapter identity has forbidden roles: {sorted(forbidden)}")
    for doctype in ("Account", "Company", "Customer", "Item", "Item Price", "Bin", "Warehouse"):
        _ensure_docperm(doctype, SERVICE_ROLE, read=1)
    _ensure_docperm("Sales Order", SERVICE_ROLE, read=1, write=1, create=1, submit=1)
    _ensure_docperm("Payment Entry", SERVICE_ROLE, read=1, write=1, create=1, submit=1)
    _ensure_docperm(
        "Stock Reservation Entry",
        SERVICE_ROLE,
        read=1,
        write=1,
        create=1,
        submit=1,
        cancel=1,
    )
    return email


def _ensure_docperm(doctype, role, read=0, write=0, create=0, submit=0, cancel=0):
    filters = {"parent": doctype, "role": role, "permlevel": 0}
    grants = {
        "read": read,
        "write": write,
        "create": create,
        "submit": submit,
        "cancel": cancel,
    }
    permission = frappe.db.get_value(
        "Custom DocPerm",
        filters,
        ["name", *grants],
        as_dict=True,
    )
    if permission:
        for ptype, granted in grants.items():
            if granted and not permission.get(ptype):
                frappe.db.set_value(
                    "Custom DocPerm",
                    permission.name,
                    ptype,
                    1,
                    update_modified=False,
                )
        return
    frappe.get_doc({
        "doctype": "Custom DocPerm", "parent": doctype, "parenttype": "DocType",
        "parentfield": "permissions", "role": role, "permlevel": 0,
        **grants,
    }).insert(ignore_permissions=True)


def _effective_service_permissions(service):
    expected = {
        "Account": ("read",),
        "Company": ("read",),
        "Customer": ("read",),
        "Item": ("read",),
        "Item Price": ("read",),
        "Bin": ("read",),
        "Warehouse": ("read",),
        "Sales Order": ("read", "write", "create", "submit"),
        "Payment Entry": ("read", "write", "create", "submit"),
        "Stock Reservation Entry": ("read", "write", "create", "submit", "cancel"),
    }
    effective = {
        doctype: {
            permission: frappe.has_permission(doctype, ptype=permission, user=service)
            for permission in permissions
        }
        for doctype, permissions in expected.items()
    }
    effective["Payment Entry"]["cancel"] = frappe.has_permission(
        "Payment Entry", ptype="cancel", user=service
    )
    effective["Payment Entry"]["delete"] = frappe.has_permission(
        "Payment Entry", ptype="delete", user=service
    )
    effective["Stock Reservation Entry"]["delete"] = frappe.has_permission(
        "Stock Reservation Entry", ptype="delete", user=service
    )
    denied = [
        f"{doctype}:{permission}"
        for doctype, permissions in effective.items()
        for permission, granted in permissions.items()
        if permission in expected[doctype] and not granted
    ]
    if denied:
        frappe.throw(f"Isolated Adapter service permissions are incomplete: {denied}")
    if effective["Payment Entry"]["cancel"] or effective["Payment Entry"]["delete"]:
        frappe.throw("The isolated Adapter service identity must not cancel or delete Payment Entries.")
    if effective["Stock Reservation Entry"]["delete"]:
        frappe.throw("The isolated Adapter service identity must not delete Stock Reservation Entries.")
    return effective


def _effective_permission_matrix(identities):
    doctypes = frappe.get_all(
        "DocType",
        filters={"istable": 0},
        fields=["name"],
        order_by="name asc",
    )
    matrix = {}
    for label, email in identities.items():
        grants = []
        for row in doctypes:
            for permission in PERMISSION_TYPES:
                if frappe.has_permission(row.name, ptype=permission, user=email):
                    grants.append({"doctype": row.name, "permission": permission})
        user = frappe.db.get_value(
            "User",
            email,
            ["enabled", "role_profile_name"],
            as_dict=True,
        )
        matrix[label] = {
            "user": email,
            "enabled": bool(user.enabled),
            "roles": sorted(frappe.get_roles(email) or []),
            "role_profile": user.role_profile_name,
            "user_permissions": frappe.get_all(
                "User Permission",
                filters={"user": email},
                fields=[
                    "allow",
                    "for_value",
                    "applicable_for",
                    "is_default",
                    "hide_descendants",
                ],
                order_by="allow asc, for_value asc",
            ),
            "effective_grants": grants,
        }
    return {
        "scope": "All non-child DocTypes; doctype-level Frappe permission checks.",
        "doctype_count": len(doctypes),
        "permission_types": list(PERMISSION_TYPES),
        "checks_per_identity": len(doctypes) * len(PERMISSION_TYPES),
        "identities": matrix,
    }


def _effective_cashier_payment_permissions(cashier):
    effective = {
        doctype: {
            "read": frappe.has_permission(doctype, ptype="read", user=cashier),
        }
        for doctype in ("Account", "Company", "Customer")
    }
    effective["Payment Entry"] = {
        permission: frappe.has_permission("Payment Entry", ptype=permission, user=cashier)
        for permission in ("create", "submit")
    }
    if (
        any(not effective[doctype]["read"] for doctype in ("Account", "Company", "Customer"))
        or not effective["Payment Entry"]["create"]
        or effective["Payment Entry"]["submit"]
    ):
        frappe.throw(
            "The synthetic Cashier must have Account/Company/Customer read and Payment Entry create without submit."
        )
    return effective


def _effective_cashier_order_permissions(cashier):
    effective = {
        doctype: {
            permission: frappe.has_permission(doctype, ptype=permission, user=cashier)
            for permission in permissions
        }
        for doctype, permissions in {
            "Item": ("read", "write", "create", "submit", "cancel"),
            "Sales Order": ("read", "write", "create", "submit", "cancel"),
        }.items()
    }
    if (
        not effective["Item"]["read"]
        or any(effective["Item"][permission] for permission in ("write", "create", "submit", "cancel"))
        or not effective["Sales Order"]["read"]
        or effective["Sales Order"]["write"]
        or effective["Sales Order"]["create"]
        or effective["Sales Order"]["submit"]
        or effective["Sales Order"]["cancel"]
    ):
        frappe.throw(
            "Cashier must have Item read and Sales Order read without mutation permissions."
        )
    return effective


def _effective_kitchen_financial_permissions(kitchen):
    effective = {
        doctype: {
            permission: frappe.has_permission(doctype, ptype=permission, user=kitchen)
            for permission in ("read", "write", "create", "submit", "cancel")
        }
        for doctype in ("Account", "Company", "Customer", "Sales Invoice", "Payment Entry", "Item")
    }
    readable_operational_doctypes = ("Account", "Company", "Customer", "Item")
    invoice_permission = frappe.db.get_value(
        "Custom DocPerm",
        {"parent": "Sales Invoice", "role": "Kitchen Staff", "permlevel": 0},
        ["read", "if_owner", "write", "create", "submit", "cancel", "delete"],
        as_dict=True,
    )
    if (
        any(not effective[doctype]["read"] for doctype in readable_operational_doctypes)
        or effective["Payment Entry"]["read"]
        or not invoice_permission
        or not invoice_permission.read
        or not invoice_permission.if_owner
        or any(
            invoice_permission[permission]
            for permission in ("write", "create", "submit", "cancel", "delete")
        )
        or any(
            permissions[permission]
            for permissions in effective.values()
            for permission in ("write", "create", "submit", "cancel")
        )
    ):
        frappe.throw(
            "Kitchen Staff must have operational reference reads, owner-scoped Sales Invoice reads, and no Payment Entry access."
        )
    return {
        "effective": effective,
        "sales_invoice_permission": invoice_permission,
    }


def _service_permission_report(service):
    return frappe.get_all(
        "Custom DocPerm", filters={"role": SERVICE_ROLE},
        fields=["parent", "permlevel", "read", "write", "create", "submit"],
        order_by="parent asc",
    )


def _stock_report():
    return {
        "stock_entries": frappe.db.count("Stock Entry", {"company": COMPANY}),
        "stock_ledger_entries": frappe.db.count("Stock Ledger Entry", {"company": COMPANY}),
        "warehouse_reservations": frappe.db.count("Stock Reservation Entry", {"warehouse": WAREHOUSE}),
        "warehouse_bins": frappe.db.count("Bin", {"warehouse": WAREHOUSE}),
        "synthetic_item_bins": frappe.db.count("Bin", {"item_code": ITEM_CODE}),
    }


def _assert_no_stock():
    state = _stock_report()
    if any(state.values()):
        frappe.throw(f"Stock seeding or movement was detected in the no-stock cycle: {state}")


def _assert_isolated(run_id):
    if not re.fullmatch(r"[a-f0-9]{10}", str(run_id or "")):
        frappe.throw("A ten-character M5 run ID is required.")
    if frappe.local.site not in (
        f"m5full-{run_id}.local",
        f"m3-{run_id}.local",
    ) or frappe.conf.get("db_host") != "db":
        frappe.throw("Refusing fixtures or verification outside the matching disposable M5 site.")
    if frappe.session.user != "Administrator":
        frappe.throw("Fixture setup and evidence collection require the bench setup session only.")


def verify_api_surface_deny_logs(run_id):
    _assert_isolated(run_id)
    expected_users = (
        f"m5-cashier-{run_id}@example.test",
        f"m5-kitchen-{run_id}@example.test",
        f"m5-adapter-{run_id}@example.test",
    )
    expected_paths = {
        "/api/resource/Comment",
        "/api/method/frappe.ping",
        "/api/method/frappe.get_list",
        f"/api/resource/User/m5-adapter-{run_id}@example.test",
    }
    logs = frappe.get_all(
        "Error Log",
        filters={"method": "Crispy Haven M5 API access denied"},
        fields=["error"],
        order_by="creation desc",
        limit_page_length=100,
    )
    messages = [str(row.error or "") for row in logs]
    observations = []
    for user in expected_users:
        for path in expected_paths:
            matched = [
                message
                for message in messages
                if f'"user":"{user}"' in message
                and f'"path":"{path}"' in message
                and '"reason":"path-not-allowed"' in message
            ]
            if matched:
                observations.append({"user": user, "path": path, "logged": True})
            elif path in {
                "/api/method/frappe.ping",
                "/api/resource/Comment",
                "/api/method/frappe.get_list",
                f"/api/resource/User/m5-adapter-{run_id}@example.test",
            }:
                if user == expected_users[0] and path not in {
                    "/api/resource/Comment",
                    "/api/method/frappe.ping",
                }:
                    continue
                if user == expected_users[1] and path not in {
                    "/api/resource/Comment",
                    "/api/method/frappe.ping",
                }:
                    continue
                if user == expected_users[2] and path not in {
                    "/api/resource/Comment",
                    "/api/method/frappe.get_list",
                    f"/api/resource/User/m5-adapter-{run_id}@example.test",
                }:
                    continue
                frappe.throw(f"Missing request-boundary denial log for {user} {path}.")
    if any(
        "Authorization" in message or "Cookie" in message
        for message in messages
    ):
        frappe.throw("A request-boundary denial log exposed a credential header.")
    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "denial_log_title": "Crispy Haven M5 API access denied",
        "observations": observations,
        "credential_headers_exposed": False,
    }
    print(frappe.as_json(report, indent=2))
    return report
