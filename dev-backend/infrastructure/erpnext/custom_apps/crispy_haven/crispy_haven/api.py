import base64
import hashlib
import hmac
import json
import math
import re
import secrets
import traceback
from datetime import datetime, timedelta, timezone

import frappe
from frappe import _
from frappe.utils import flt, getdate, nowdate

from crispy_haven.order_validation import CHECKLIST_INCOMPLETE_MESSAGE
from crispy_haven.site_setup import CUSTOMER
from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
from erpnext.accounts.doctype.sales_invoice.sales_invoice import make_sales_return
from erpnext.selling.doctype.sales_order.sales_order import make_sales_invoice


COMPANY = "Crispy Haven - CH"
WAREHOUSE = "Main-Kitchen CH"
ORDER_TTL = timedelta(minutes=10)
CLIENT_REFERENCE_RE = re.compile(r"^[A-Za-z0-9._:-]{8,100}$")
PAYMENT_IDEMPOTENCY_RE = re.compile(r"^[A-Za-z0-9._:-]{8,128}$")
OFFLINE_IDENTIFIER_RE = re.compile(r"^[A-Za-z0-9._:-]{8,128}$")
PAYMENT_METHODS = {"Cash", "Card", "E-Wallet", "Maya QR"}
DEMO_PAYMENT_METHODS = {"Card", "E-Wallet"}
ORDER_QUERY_STATUSES = {
    "Awaiting Payment",
    "Awaiting Kitchen",
    "Preparing",
    "Ready",
    "Completed",
    "Voided",
    "Expired",
    "Rejected",
}
STATUS_HISTORY_EVENT_STATES = {
    "order_created": "Awaiting Payment",
    "payment_advance_confirmed": "Awaiting Kitchen",
    "simulated_payment_resolved": "Awaiting Kitchen",
    "acceptance_reconciliation_confirmed": "Preparing",
    "kitchen_accepted": "Preparing",
    "kitchen_rejected": "Rejected",
    "ready": "Ready",
    "completed": "Completed",
    "refund_completed": "Completed",
    "voided": "Voided",
    "expired": "Expired",
}
DEMO_PAYMENT_SCENARIO_SETTING = "crispy_haven_demo_payment_scenario"
SIMULATION_LABEL = "SIMULATED — NOT PROVIDER SETTLED"
VAT_RATE = 0.12
SENIOR_PWD_DISCOUNT_RATE = 0.20
DISCOUNT_TYPES = {"NONE", "SENIOR", "PWD"}
DISCOUNT_ID_RE = re.compile(r"^[A-Za-z0-9-]{6,}$")
KITCHEN_ROLES = {"Kitchen Staff", "Kitchen Staff User"}
CASHIER_ROLES = {"Cashier", "Cashier User"}
RECONCILIATION_USER_SETTING = "crispy_haven_reconciliation_user"
# Keep reconciliation unavailable until a least-privilege role is separately approved.
APPROVED_RECONCILIATION_ROLES = frozenset()
FORBIDDEN_RECONCILIATION_ROLES = {"Administrator", "System Manager"}
FORBIDDEN_ADAPTER_SERVICE_ROLES = {
    "Administrator",
    "System Manager",
    "Restaurant Admin / Manager",
    "Cashier",
    "Cashier User",
    "Kitchen Staff",
    "Kitchen Staff User",
}


def _configured_reconciliation_user():
    return str(frappe.conf.get(RECONCILIATION_USER_SETTING) or "").strip()


def _require_reconciliation_user():
    """Require the configured Business Owner account, never a caller-supplied actor."""
    expected_user = _configured_reconciliation_user()
    session_user = str(frappe.session.user or "").strip()
    is_platform_identity = expected_user.casefold() in {"administrator", "guest"}
    if (
        not expected_user
        or is_platform_identity
        or session_user != expected_user
    ):
        frappe.throw(
            _("Only the designated reconciliation user may reconcile financial outcomes."),
            frappe.PermissionError,
        )
    roles = set(frappe.get_roles(session_user) or [])
    if (
        not roles.intersection(APPROVED_RECONCILIATION_ROLES)
        or FORBIDDEN_RECONCILIATION_ROLES.intersection(roles)
    ):
        frappe.throw(
            _("Only the designated reconciliation user may reconcile financial outcomes."),
            frappe.PermissionError,
        )
    return session_user


def _assert_payment_reconciliation_state(attempt, order):
    """Fail closed when a reconciliation could reopen or misclassify an order."""
    if order.docstatus != 1:
        frappe.throw(_("Only a submitted Sales Order can be reconciled."), frappe.ValidationError)
    if attempt.is_simulated or attempt.payment_method != "Cash":
        frappe.throw(
            _("Simulated or non-Cash payment attempts cannot be reconciled as a real advance."),
            frappe.ValidationError,
        )
    if order.custom_ch_demo_payment:
        frappe.throw(
            _("A simulated order cannot be reconciled as a real payment advance."),
            frappe.ValidationError,
        )

    order_status = str(order.custom_ch_restaurant_status or "")
    if attempt.status == "Confirmed":
        if order_status not in {"Awaiting Payment", "Awaiting Kitchen", "Preparing", "Ready", "Completed"}:
            frappe.throw(
                _("A confirmed payment cannot reopen a rejected, voided, or expired order."),
                frappe.ValidationError,
            )
        return

    retryable_failure = (
        attempt.status == "Failed"
        and str(attempt.failure_reason or "").startswith("CONFIRMED_NON_COMMIT:")
    )
    if (
        attempt.status not in {"Pending", "Outcome Unknown", "Retry Exhausted"}
        and not retryable_failure
    ):
        frappe.throw(
            _("This payment attempt is terminal or is not eligible for reconciliation."),
            frappe.ValidationError,
        )
    if order_status != "Awaiting Payment":
        frappe.throw(
            _("Only an order still awaiting payment can have an unresolved advance reconciled."),
            frappe.ValidationError,
        )


@frappe.whitelist(methods=["POST"])
def reconcile_payment_outcome(
    sales_order,
    decision,
    evidence_reference,
    reason,
):
    reconciler = _require_reconciliation_user()
    sales_order = str(sales_order or "").strip()
    decision = str(decision or "").strip().upper()
    evidence_reference = str(evidence_reference or "").strip()
    reason = str(reason or "").strip()
    if not sales_order:
        frappe.throw(_("A Sales Order is required."))
    if not evidence_reference:
        frappe.throw(_("An authoritative evidence reference is required."))
    if not reason:
        frappe.throw(_("A reconciliation reason is required."))
    if decision not in {"CONFIRM_AUTHORITATIVE_ADVANCE", "MARK_OUTCOME_UNKNOWN"}:
        frappe.throw(_("Unsupported reconciliation decision."))

    order = _lock_sales_order(sales_order)
    attempt_name = order.get("custom_ch_payment_attempt")
    if not attempt_name:
        frappe.throw(_("This order has no Payment Attempt to reconcile."))
    attempt = frappe.get_doc("Payment Attempt", attempt_name, for_update=True)
    _assert_payment_reconciliation_state(attempt, order)
    if attempt.status == "Confirmed" and decision != "CONFIRM_AUTHORITATIVE_ADVANCE":
        frappe.throw(
            _("A confirmed payment cannot be changed back to an unknown outcome."),
            frappe.ValidationError,
        )

    if decision == "MARK_OUTCOME_UNKNOWN":
        attempt.status = "Outcome Unknown"
        attempt.failure_reason = "Reconciliation decision retained the outcome as unknown."
        attempt.save(ignore_permissions=True)
        _record_event(
            order,
            "payment_reconciliation_unknown",
            {
                "reason": reason,
                "evidence_reference": evidence_reference,
                "attempt": attempt.name,
            },
            reconciler,
        )
        frappe.db.commit()
        return _serialize_payment_attempt(attempt)

    operation_key = f"{attempt.accounting_operation_id}:{int(attempt.accounting_retry_count or 0)}"
    payment_entry = _find_payment_entry_for_operation(operation_key)
    if not payment_entry or payment_entry.docstatus != 1:
        attempt.status = "Outcome Unknown"
        attempt.failure_reason = "No submitted Payment Entry matched the authoritative operation identity."
        attempt.save(ignore_permissions=True)
        _record_event(
            order,
            "payment_reconciliation_rejected",
            {
                "reason": reason,
                "evidence_reference": evidence_reference,
                "attempt": attempt.name,
                "result": "No authoritative submitted advance was found.",
            },
            reconciler,
        )
        frappe.db.commit()
        frappe.throw(_("No authoritative submitted advance was found; further action remains blocked."))

    result = _finalize_payment_entry(attempt, order, payment_entry, reconciler)
    attempt.reload()
    _record_event(
        order,
        "payment_reconciliation_confirmed",
        {
            "reason": reason,
            "evidence_reference": evidence_reference,
            "attempt": attempt.name,
            "payment_entry": payment_entry.name,
        },
        reconciler,
    )
    return result


@frappe.whitelist(methods=["POST"])
def reconcile_acceptance_outcome(
    sales_order,
    decision,
    evidence_reference,
    reason,
):
    reconciler = _require_reconciliation_user()
    sales_order = str(sales_order or "").strip()
    decision = str(decision or "").strip().upper()
    evidence_reference = str(evidence_reference or "").strip()
    reason = str(reason or "").strip()
    if not sales_order:
        frappe.throw(_("A Sales Order is required."))
    if not evidence_reference:
        frappe.throw(_("An authoritative evidence reference is required."))
    if not reason:
        frappe.throw(_("A reconciliation reason is required."))
    if decision not in {"CONFIRM_AUTHORITATIVE_ACCEPTANCE", "MARK_OUTCOME_UNKNOWN"}:
        frappe.throw(_("Unsupported acceptance reconciliation decision."))

    order = _lock_sales_order(sales_order)
    if order.docstatus != 1 or order.custom_ch_restaurant_status != "Awaiting Kitchen":
        frappe.throw(
            _("Only an order awaiting kitchen acceptance can be reconciled."),
            frappe.ValidationError,
        )
    acceptance_status = str(order.custom_ch_acceptance_status or "")
    if decision == "CONFIRM_AUTHORITATIVE_ACCEPTANCE" and acceptance_status != "Outcome Unknown":
        frappe.throw(
            _("Only an acceptance with an unknown outcome can be authoritatively confirmed."),
            frappe.ValidationError,
        )
    if decision == "MARK_OUTCOME_UNKNOWN" and acceptance_status not in {"Not Started", "Outcome Unknown"}:
        frappe.throw(
            _("This acceptance state is terminal or is not eligible for reconciliation."),
            frappe.ValidationError,
        )

    material_issue_key = f"{order.name}:material-issue"
    sales_invoice_key = f"{order.name}:sales-invoice"
    stock_items = [item for item in order.items if item.is_stock_item]

    if decision == "MARK_OUTCOME_UNKNOWN":
        order.db_set(
            {
                "custom_ch_acceptance_status": "Outcome Unknown",
                "custom_ch_material_issue_status": "Outcome Unknown",
                "custom_ch_sales_invoice_status": "Outcome Unknown",
            },
            update_modified=False,
        )
        _record_event(
            order,
            "acceptance_reconciliation_unknown",
            {
                "reason": reason,
                "evidence_reference": evidence_reference,
            },
            reconciler,
        )
        frappe.db.commit()
        return _serialize_order(order)

    issue = _find_stock_entry_for_operation(material_issue_key)
    invoice = _find_sales_invoice_for_operation(sales_invoice_key)
    if not invoice or (stock_items and not issue) or (not stock_items and issue):
        _record_event(
            order,
            "acceptance_reconciliation_rejected",
            {
                "reason": reason,
                "evidence_reference": evidence_reference,
                "result": "Required operation-keyed documents are absent or a non-stock order has an unexpected Material Issue.",
            },
            reconciler,
        )
        frappe.db.commit()
        frappe.throw(_("Authoritative acceptance evidence is incomplete or conflicts with the order items."))

    material_issue_error = _verify_material_issue(issue, order, stock_items) if stock_items else None
    invoice_error = _verify_sales_invoice(invoice, order, bool(order.custom_ch_demo_payment))
    if material_issue_error or invoice_error:
        errors = "; ".join(error for error in (material_issue_error, invoice_error) if error)
        _record_event(
            order,
            "acceptance_reconciliation_rejected",
            {
                "reason": reason,
                "evidence_reference": evidence_reference,
                "result": errors,
            },
            reconciler,
        )
        frappe.db.commit()
        frappe.throw(_("Acceptance evidence conflicts: {0}").format(errors), frappe.ValidationError)

    if order.custom_ch_payment_attempt:
        attempt = frappe.get_doc("Payment Attempt", order.custom_ch_payment_attempt)
        attempt.sales_invoice = invoice.name
        attempt.save(ignore_permissions=True)
    order.db_set(
        {
            "custom_ch_restaurant_status": "Preparing",
            "custom_ch_kitchen_accepted_at": _utc_now_naive(),
            "custom_ch_kitchen_accepted_by": reconciler,
            "custom_ch_stock_entry": issue.name if issue else None,
            "custom_ch_sales_invoice": invoice.name,
            "custom_ch_acceptance_status": "Completed",
            "custom_ch_material_issue_status": "Verified" if stock_items else "Not Required",
            "custom_ch_sales_invoice_status": "Verified",
        },
        update_modified=False,
    )
    _record_event(
        order,
        "acceptance_reconciliation_confirmed",
        {
            "reason": reason,
            "evidence_reference": evidence_reference,
            "stock_entry": issue.name if issue else None,
            "sales_invoice": invoice.name,
        },
        reconciler,
    )
    order.reload()
    return _serialize_order(order)


@frappe.whitelist(methods=["POST"])
def create_order(items, order_type, client_reference, table_number=None):
    frappe.has_permission("Sales Order", ptype="create", throw=True)
    if isinstance(items, str):
        items = frappe.parse_json(items)
    if isinstance(items, dict):
        items = [items]
    order_type = str(order_type or "")
    table_number = str(table_number or "").strip().upper()
    client_reference = str(client_reference or "").strip()
    if table_number and (order_type != "Dine-in" or not re.fullmatch(r"T[0-9]{2}", table_number)):
        frappe.throw(_("Table number must use the format T07 and is only valid for Dine-in orders."))
    if not CLIENT_REFERENCE_RE.fullmatch(client_reference):
        frappe.throw(_("A valid unique client reference is required."))
    if order_type not in ("Dine-in", "Take-out"):
        frappe.throw(_("Order type must be Dine-in or Take-out."))
    _validate_requested_items(items)

    existing = frappe.db.get_value(
        "Sales Order",
        {"custom_ch_client_ref": client_reference},
        "name",
    )
    if existing:
        existing_order = frappe.get_doc("Sales Order", existing)
        if not _order_request_matches(existing_order, items, order_type, table_number):
            frappe.throw(
                _("The client reference was already used for a different order request."),
                frappe.ValidationError,
            )
        return _serialize_order(existing_order)

    frappe.db.savepoint("create_crispy_haven_order")
    try:
        company = frappe.get_doc("Company", COMPANY)
        if not frappe.db.exists("Warehouse", WAREHOUSE):
            frappe.throw(_("Operational warehouse {0} is not configured.").format(WAREHOUSE))
        if not frappe.db.exists("Customer", CUSTOMER):
            frappe.throw(_("Customer {0} is not configured.").format(CUSTOMER))

        order = frappe.get_doc(
            {
                "doctype": "Sales Order",
                "customer": CUSTOMER,
                "company": COMPANY,
                "transaction_date": nowdate(),
                "delivery_date": getdate(),
                "selling_price_list": "Standard Selling",
                "currency": company.default_currency,
                "set_warehouse": WAREHOUSE,
                "reserve_stock": 1,
                "custom_ch_client_ref": client_reference,
                "custom_ch_public_order_ref": secrets.token_urlsafe(16),
                "custom_ch_order_type": order_type,
                "custom_ch_table_number": table_number or None,
                "custom_ch_restaurant_status": "Awaiting Payment",
            }
        )
        for requested in items:
            order.append(
                "items",
                {
                    "item_code": requested["item_code"],
                    "qty": flt(requested["qty"]),
                    "warehouse": WAREHOUSE,
                    "reserve_stock": 1,
                    "delivery_date": order.delivery_date,
                },
            )

        order.set_missing_values()
        order.calculate_taxes_and_totals()
        order.insert(ignore_permissions=True)
        order.submit()

        _assert_full_reservation(order)
        submitted_at = datetime.now(timezone.utc)
        expires_at = submitted_at + ORDER_TTL
        order.db_set(
            {
                "custom_ch_restaurant_status": "Awaiting Payment",
                "custom_ch_expires_at_utc": _to_utc_iso(expires_at),
                "custom_ch_expires_at": _to_utc_naive(expires_at),
            },
            update_modified=False,
        )
        _create_checklists(order)
        _record_event(
            order,
            "order_created",
            "Kiosk order submitted and inventory reserved.",
            idempotency_key=client_reference,
        )
    except (frappe.DuplicateEntryError, frappe.UniqueValidationError):
        frappe.db.rollback(save_point="create_crispy_haven_order")
        existing = frappe.db.get_value(
            "Sales Order",
            {"custom_ch_client_ref": client_reference},
            "name",
            for_update=True,
        )
        if existing:
            existing_order = frappe.get_doc("Sales Order", existing, for_update=True)
            if not _order_request_matches(existing_order, items, order_type, table_number):
                frappe.throw(
                    _("The client reference was already used for a different order request."),
                    frappe.ValidationError,
                )
            return _serialize_order(existing_order)
        raise

    order.reload()
    return _serialize_order(order)


@frappe.whitelist(methods=["GET"])
def get_order_by_client_reference(client_reference):
    frappe.has_permission("Sales Order", ptype="read", throw=True)
    client_reference = str(client_reference or "").strip()
    if not CLIENT_REFERENCE_RE.fullmatch(client_reference):
        frappe.throw(_("A valid client reference is required."))

    existing = frappe.db.get_value(
        "Sales Order",
        {"custom_ch_client_ref": client_reference},
        "name",
    )
    return {
        "order": _serialize_order(frappe.get_doc("Sales Order", existing)) if existing else None
    }


@frappe.whitelist(methods=["POST"])
def sync_offline_operation(
    operation_id,
    device_id,
    operation_type,
    payload,
    actor_user=None,
):
    operation_id = str(operation_id or "").strip()
    device_id = str(device_id or "").strip()
    operation_type = str(operation_type or "").strip().lower()
    if not OFFLINE_IDENTIFIER_RE.fullmatch(operation_id):
        frappe.throw(_("A valid offline operation ID is required."))
    if not OFFLINE_IDENTIFIER_RE.fullmatch(device_id):
        frappe.throw(_("A valid offline device ID is required."))
    if operation_type in {"edit", "void"}:
        frappe.throw(
            _("Offline order edits and voids are disabled pending effective-permission verification and separate approval."),
            frappe.PermissionError,
        )
    if operation_type != "create":
        frappe.throw(_("Only offline order creation can be synchronized."))
    if isinstance(payload, str):
        payload = frappe.parse_json(payload)
    if not isinstance(payload, dict):
        frappe.throw(_("The offline operation payload must be an object."))

    if actor_user:
        frappe.throw(_("Kiosk order creation does not accept a client-supplied actor."))
    actor = str(frappe.session.user or "")
    expected_fields = {"items", "order_type", "client_reference"}
    if set(payload) != expected_fields:
        frappe.throw(_("The offline operation payload has unsupported or missing fields."))

    canonical_request = json.dumps(
        {"operation_type": operation_type, "payload": payload},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    )
    payload_hash = hashlib.sha256(canonical_request.encode("utf-8")).hexdigest()
    operation_key = hashlib.sha256(
        f"{device_id}|{operation_id}".encode("utf-8")
    ).hexdigest()

    previous = frappe.db.get_value(
        "Offline Operation",
        operation_key,
        ["payload_hash", "status", "result_json", "sales_order"],
        as_dict=True,
        for_update=True,
    )
    if previous:
        return _replay_offline_operation(
            previous,
            operation_id,
            device_id,
            operation_type,
            payload_hash,
        )

    # Keep the idempotency record and order mutation in the same request transaction.
    frappe.db.savepoint("offline_operation_insert")
    try:
        operation = frappe.get_doc(
            {
                "doctype": "Offline Operation",
                "operation_key": operation_key,
                "operation_id": operation_id,
                "device_id": device_id,
                "actor_user": actor,
                "operation_type": operation_type,
                "payload_hash": payload_hash,
                "status": "Processing",
            }
        ).insert(ignore_permissions=True)
    except (frappe.DuplicateEntryError, frappe.UniqueValidationError):
        frappe.db.rollback(save_point="offline_operation_insert")
        previous = frappe.db.get_value(
            "Offline Operation",
            operation_key,
            ["payload_hash", "status", "result_json", "sales_order"],
            as_dict=True,
            for_update=True,
        )
        if not previous:
            raise
        return _replay_offline_operation(
            previous,
            operation_id,
            device_id,
            operation_type,
            payload_hash,
        )

    order_result = create_order(
        payload["items"],
        payload["order_type"],
        payload["client_reference"],
    )

    committed_order = frappe.get_doc("Sales Order", order_result["id"])
    operation.sales_order = committed_order.name
    operation.status = "Committed"
    operation.result_json = frappe.as_json(order_result)
    operation.save(ignore_permissions=True)
    _record_event(
        committed_order,
        "offline_operation_committed",
        {
            "operation_id": operation_id,
            "device_id": device_id,
            "operation_type": operation_type,
            "payload_hash": payload_hash,
        },
        actor,
    )
    return {
        "operation_id": operation_id,
        "device_id": device_id,
        "operation_type": operation_type,
        "status": "Committed",
        "replayed": False,
        "order": order_result,
    }


def _replay_offline_operation(previous, operation_id, device_id, operation_type, payload_hash):
    if not hmac.compare_digest(str(previous.payload_hash or ""), payload_hash):
        frappe.throw(_("The offline operation ID was reused with a different payload."), frappe.ValidationError)
    if previous.status != "Committed" or not previous.result_json:
        return {
            "operation_id": operation_id,
            "device_id": device_id,
            "operation_type": operation_type,
            "status": "Outcome Unknown",
            "replayed": True,
            "order": None,
        }
    return {
        "operation_id": operation_id,
        "device_id": device_id,
        "operation_type": operation_type,
        "status": "Committed",
        "replayed": True,
        "order": json.loads(previous.result_json),
    }


@frappe.whitelist(methods=["POST"])
def record_payment(
    sales_order,
    payment_method,
    idempotency_key,
    actor_user,
    cash_tendered=None,
    reference_no=None,
    cash_received_confirmed=False,
    discount_type="NONE",
    discount_id_number="",
    discount_id_verified=False,
):
    actor_user = _require_actor(actor_user, CASHIER_ROLES)
    try:
        sales_order = _lock_sales_order(sales_order)
    except frappe.QueryDeadlockError:
        frappe.throw(
            _("The order changed while payment was being submitted; check its current status before retrying."),
            frappe.ValidationError,
        )
    payment_method = str(payment_method or "")
    idempotency_key = str(idempotency_key or "").strip()
    if payment_method not in PAYMENT_METHODS:
        frappe.throw(_("Unsupported payment method."))
    if not PAYMENT_IDEMPOTENCY_RE.fullmatch(idempotency_key):
        frappe.throw(_("A valid payment idempotency key is required."))

    # This deployment has no authoritative external provider adapter. Never
    # create an ERPNext advance as proof that Card/E-Wallet funds were collected.
    if payment_method in {"Card", "E-Wallet"}:
        frappe.throw(
            _("Card and E-Wallet collection are disabled until an authenticated provider confirmation interface is configured."),
            frappe.ValidationError,
        )

    if sales_order.docstatus != 1:
        frappe.throw(_("This Sales Order is not submitted."))

    totals = _calculate_payment_totals(sales_order, discount_type, discount_id_number)
    discount_verified = totals["discount_type"] != "NONE" and (
        discount_id_verified is True
        or str(discount_id_verified).lower() in ("1", "true")
    )
    if totals["discount_type"] != "NONE" and not discount_verified:
        frappe.throw(_("The Cashier must confirm that the original discount ID was checked."), frappe.ValidationError)
    amount = totals["net_amount_payable"]
    if payment_method == "Cash":
        if not (cash_received_confirmed is True or str(cash_received_confirmed).lower() in ("1", "true")):
            frappe.throw(_("Cash payment requires an explicit Cashier confirmation that physical cash was received."))
        tendered = flt(cash_tendered)
        if tendered < amount:
            frappe.throw(_("Cash received must cover the full payable amount."))
    else:
        tendered = amount

    reference_no = str(reference_no or "").strip()
    fingerprint = _payment_request_fingerprint(
        sales_order=sales_order.name,
        payment_method=payment_method,
        amount=amount,
        currency=sales_order.currency,
        cash_tendered=tendered if payment_method == "Cash" else 0,
        reference_no=reference_no,
        cash_received_confirmed=bool(cash_received_confirmed),
        actor_user=actor_user,
        discount_type=totals["discount_type"],
        discount_id_number=totals["discount_id_number"],
        discount_id_verified=discount_verified,
    )

    previous = frappe.db.get_value(
        "Payment Attempt",
        {"idempotency_key": idempotency_key},
        [
            "name",
            "sales_order",
            "payment_method",
            "status",
            "payment_entry",
            "amount",
            "gross_total",
            "discount_type",
            "vat_exempt_sales",
            "discount_amount",
            "net_amount_payable",
            "cash_tendered",
            "change_due",
            "is_simulated",
            "request_fingerprint",
            "accounting_retry_count",
            "accounting_operation_id",
            "actor_user",
            "failure_reason",
        ],
        as_dict=True,
        for_update=True,
    )
    if previous:
        if (
            previous.sales_order != sales_order.name
            or previous.payment_method != payment_method
            or previous.request_fingerprint != fingerprint
        ):
            frappe.throw(_("The payment idempotency key was already used for a different request."))
        if previous.status == "Confirmed":
            return _reconcile_confirmed_payment_attempt(previous, sales_order)
        if previous.status == "Simulated":
            return _serialize_payment_attempt(previous)
        if previous.status == "Failed" and str(previous.failure_reason or "").startswith("CONFIRMED_NON_COMMIT:"):
            if int(previous.accounting_retry_count or 0) >= 2:
                attempt = frappe.get_doc("Payment Attempt", previous.name, for_update=True)
                attempt.status = "Retry Exhausted"
                attempt.failure_reason = "RETRY_EXHAUSTED: two additional automatic retries were used after confirmed non-commit."
                attempt.save(ignore_permissions=True)
                _record_event(
                    sales_order,
                    "payment_retry_exhausted",
                    f"Payment Attempt {attempt.name} exhausted the two-additional-retry budget after confirmed non-commit. Manual reconciliation is required.",
                    actor_user,
                    idempotency_key=idempotency_key,
                )
                _notify_reconciliation_user(
                    sales_order,
                    "payment_retry_exhausted",
                    f"Payment Attempt {attempt.name} exhausted automatic retries.",
                )
                frappe.db.commit()
                frappe.throw(_("The payment retry limit is exhausted. Manual reconciliation is required."))
            operation_id = frappe.db.get_value("Payment Attempt", previous.name, "accounting_operation_id")
            operation_key = f"{operation_id}:{int(previous.accounting_retry_count or 0)}"
            if _find_payment_entry_for_operation(operation_key):
                attempt = frappe.get_doc("Payment Attempt", previous.name, for_update=True)
                attempt.status = "Outcome Unknown"
                attempt.failure_reason = "A Payment Entry exists for an operation previously classified as non-commit."
                attempt.save(ignore_permissions=True)
                frappe.db.commit()
                frappe.throw(_("Payment records conflict; manual reconciliation is required."))
            attempt = frappe.get_doc("Payment Attempt", previous.name, for_update=True)
            attempt.accounting_retry_count = int(attempt.accounting_retry_count or 0) + 1
            attempt.status = "Pending"
            attempt.failure_reason = None
            attempt.save(ignore_permissions=True)
            frappe.db.commit()
            sales_order = _lock_sales_order(sales_order.name)
            attempt = frappe.get_doc("Payment Attempt", previous.name, for_update=True)
            return _submit_payment_entry_operation(
                attempt, sales_order, payment_method, account=_get_payment_account(payment_method),
                reference_no=reference_no, actor_user=actor_user,
            )
        if previous.status in ("Pending", "Outcome Unknown", "Retry Exhausted", "Failed"):
            return _reconcile_pending_payment_attempt(previous, sales_order)

    _expire_pending_demo_attempts(sales_order)
    if _has_active_demo_payment_attempt(sales_order.name):
        frappe.throw(
            _("Cancel the pending simulated payment attempt before accepting Cash payment."),
            frappe.ValidationError,
        )
    if sales_order.custom_ch_restaurant_status != "Awaiting Payment":
        frappe.throw(_("This order is not awaiting payment."))

    if _is_expired(sales_order):
        _expire_order(sales_order)
        frappe.db.commit()
        return {
            "status": "Expired",
            "sales_order": sales_order.name,
            "message": _("This order has expired and cannot be paid."),
        }

    if payment_method == "Maya QR":
        frappe.throw(
            _("Maya QR must use the isolated payment-attempt demonstration flow."),
            frappe.ValidationError,
        )

    account = _get_payment_account(payment_method)
    attempt = _make_payment_attempt(
        sales_order,
        payment_method,
        idempotency_key,
        actor_user,
        status="Pending",
        is_simulated=0,
        amount=amount,
        cash_tendered=tendered if payment_method == "Cash" else 0,
        change_due=(tendered - amount) if payment_method == "Cash" else 0,
        request_fingerprint=fingerprint,
        accounting_retry_count=0,
        cash_received_confirmed=bool(cash_received_confirmed),
        gross_total=totals["gross_total"],
        discount_type=totals["discount_type"],
        discount_id_number=totals["discount_id_number"],
        discount_id_verified=discount_verified,
        discount_verified_by=actor_user if discount_verified else None,
        discount_verified_at=_utc_now_naive() if discount_verified else None,
        vat_exempt_sales=totals["vat_exempt_sales"],
        discount_amount=totals["discount_amount"],
        net_amount_payable=totals["net_amount_payable"],
    )
    # Commit the logical operation before any ERPNext accounting side effect.
    frappe.db.commit()
    sales_order = _lock_sales_order(sales_order.name)
    attempt = frappe.get_doc("Payment Attempt", attempt.name, for_update=True)
    return _submit_payment_entry_operation(
        attempt, sales_order, payment_method, account=account,
        reference_no=reference_no, actor_user=actor_user,
    )


@frappe.whitelist(methods=["POST"])
def start_payment_attempt(
    sales_order,
    payment_method,
    idempotency_key,
    actor_user,
    discount_type="NONE",
    discount_id_number="",
    discount_id_verified=False,
):
    actor_user = _require_actor(actor_user, CASHIER_ROLES)
    order = _lock_sales_order(sales_order)
    payment_method = str(payment_method or "").strip()
    idempotency_key = str(idempotency_key or "").strip()
    if payment_method not in DEMO_PAYMENT_METHODS:
        frappe.throw(_("Only Card and E-Wallet demo attempts are supported."))
    if not _is_isolated_demo_environment():
        frappe.throw(_("Simulated payment attempts are available only in an isolated demo environment."))
    if not PAYMENT_IDEMPOTENCY_RE.fullmatch(idempotency_key):
        frappe.throw(_("A valid payment idempotency key is required."))
    if order.docstatus != 1 or order.custom_ch_restaurant_status != "Awaiting Payment":
        frappe.throw(_("This order is not awaiting payment."))
    if _is_expired(order):
        frappe.throw(_("This unpaid order has expired."), frappe.ValidationError)

    totals = _calculate_payment_totals(order, discount_type, discount_id_number)
    discount_verified = totals["discount_type"] != "NONE" and (
        discount_id_verified is True
        or str(discount_id_verified).lower() in ("1", "true")
    )
    if totals["discount_type"] != "NONE" and not discount_verified:
        frappe.throw(_("The Cashier must confirm that the original discount ID was checked."), frappe.ValidationError)
    amount = totals["net_amount_payable"]
    fingerprint = _payment_request_fingerprint(
        sales_order=order.name,
        payment_method=payment_method,
        amount=amount,
        currency=order.currency,
        cash_tendered=0,
        reference_no="",
        cash_received_confirmed=False,
        actor_user=actor_user,
        discount_type=totals["discount_type"],
        discount_id_number=totals["discount_id_number"],
        discount_id_verified=discount_verified,
    )
    previous = frappe.db.get_value(
        "Payment Attempt",
        {"idempotency_key": idempotency_key},
        [
            "name", "sales_order", "payment_method", "status", "amount",
            "gross_total", "discount_type", "vat_exempt_sales",
            "discount_amount", "net_amount_payable",
            "currency", "is_simulated", "request_fingerprint",
            "demo_expires_at_utc", "demo_capability_hash", "demo_result",
            "demo_result_fingerprint",
        ],
        as_dict=True,
        for_update=True,
    )
    if previous:
        if (
            previous.sales_order != order.name
            or previous.payment_method != payment_method
            or previous.request_fingerprint != fingerprint
        ):
            frappe.throw(_("The payment idempotency key was already used for a different request."))
        if previous.status == "Pending" and previous.is_simulated:
            if _demo_attempt_expired(previous):
                _expire_demo_attempt(previous.name)
                result = _serialize_demo_attempt(
                    frappe.get_doc("Payment Attempt", previous.name)
                )
                result["replayed"] = True
                return result
            capability = _demo_capability(previous) if payment_method == "E-Wallet" else None
            if capability and not hmac.compare_digest(
                hashlib.sha256(capability.encode("utf-8")).hexdigest(),
                str(previous.demo_capability_hash or ""),
            ):
                frappe.throw(_("The demo capability is unavailable; cancel this attempt and start a new one."))
            result = _serialize_demo_attempt(previous)
            result["replayed"] = True
            return result
        result = (
            _serialize_demo_attempt(previous)
            if previous.is_simulated
            else _serialize_payment_attempt(previous)
        )
        result["replayed"] = True
        return result

    _expire_pending_demo_attempts(order)
    if _has_unresolved_payment_attempt(order.name) or _has_active_demo_payment_attempt(order.name):
        frappe.throw(_("An unresolved payment attempt already exists for this order."))

    expires_at = _demo_attempt_expiry(order)
    attempt = _make_payment_attempt(
        order,
        payment_method,
        idempotency_key,
        actor_user,
        status="Pending",
        is_simulated=1,
        amount=amount,
        request_fingerprint=fingerprint,
        gross_total=totals["gross_total"],
        discount_type=totals["discount_type"],
        discount_id_number=totals["discount_id_number"],
        discount_id_verified=discount_verified,
        discount_verified_by=actor_user if discount_verified else None,
        discount_verified_at=_utc_now_naive() if discount_verified else None,
        vat_exempt_sales=totals["vat_exempt_sales"],
        discount_amount=totals["discount_amount"],
        net_amount_payable=totals["net_amount_payable"],
    )
    attempt.demo_expires_at_utc = expires_at
    capability = _demo_capability(attempt) if payment_method == "E-Wallet" else None
    attempt.demo_capability_hash = (
        hashlib.sha256(capability.encode("utf-8")).hexdigest() if capability else None
    )
    attempt.save(ignore_permissions=True)
    order.db_set(
        {
            "custom_ch_payment_attempt": attempt.name,
            "custom_ch_demo_payment": 0,
        },
        update_modified=False,
    )
    result = _serialize_demo_attempt(attempt)
    result["replayed"] = False
    return result


@frappe.whitelist(methods=["GET"])
def get_payment_attempt(sales_order, payment_attempt, actor_user):
    _require_actor(actor_user, CASHIER_ROLES)
    attempt = frappe.get_doc("Payment Attempt", str(payment_attempt), for_update=True)
    if attempt.sales_order != str(sales_order):
        frappe.throw(_("Payment Attempt does not belong to this order."), frappe.PermissionError)
    if attempt.status == "Pending" and attempt.is_simulated and _demo_attempt_expired(attempt):
        _expire_demo_attempt(attempt.name)
        attempt.reload()
    return _serialize_demo_attempt(attempt)


@frappe.whitelist(methods=["POST"])
def get_demo_payment_qr_payload(sales_order, payment_attempt, actor_user):
    actor_user = _require_actor(actor_user, CASHIER_ROLES)
    if not _is_isolated_demo_environment():
        frappe.throw(
            _("Payment QR payloads are available only in an isolated demo environment."),
            frappe.ValidationError,
        )
    order = _lock_sales_order(sales_order)
    attempt = frappe.get_doc("Payment Attempt", str(payment_attempt), for_update=True)
    if (
        attempt.sales_order != order.name
        or attempt.payment_method != "E-Wallet"
        or not attempt.is_simulated
    ):
        frappe.throw(_("Attempt cannot accept this result."), frappe.ValidationError)
    if attempt.status != "Pending":
        frappe.throw(_("Attempt cannot accept this result."), frappe.ValidationError)
    if _demo_attempt_expired(attempt):
        _expire_demo_attempt(attempt.name)
        frappe.db.commit()
        frappe.throw(_("Attempt cannot accept this result."), frappe.ValidationError)

    capability = _demo_capability(attempt)
    _verify_demo_capability(attempt, capability)
    return {
        "qr_payload": json.dumps(
            {"attemptId": attempt.name, "capability": capability},
            separators=(",", ":"),
        ),
        "expires_at_utc": attempt.demo_expires_at_utc,
    }


@frappe.whitelist(methods=["POST"])
def get_demo_payment_attempt_status(payment_attempt, demo_capability):
    _require_demo_adapter_service()
    if not _is_isolated_demo_environment():
        frappe.throw(_("E-Wallet status is available only in an isolated demo environment."))

    attempt = frappe.get_doc("Payment Attempt", str(payment_attempt))
    if attempt.payment_method != "E-Wallet" or not attempt.is_simulated:
        frappe.throw(_("Attempt cannot be read with this capability."), frappe.PermissionError)

    supplied = str(demo_capability or "").strip()
    if (
        not re.fullmatch(r"[a-f0-9]{64}", supplied)
        or not hmac.compare_digest(_demo_capability(attempt), supplied)
    ):
        frappe.throw(_("The demo payment capability is invalid."), frappe.PermissionError)

    if attempt.status == "Cancelled":
        return {"state": "CANCELLED"}
    if attempt.status == "Expired" or (
        attempt.status == "Pending" and _demo_attempt_expired(attempt)
    ):
        return {"state": "EXPIRED"}
    if attempt.status == "Failed":
        return {"state": "FAILED"}
    if attempt.status == "Simulated":
        if attempt.demo_result == "SUCCESS":
            return {"state": "SUCCEEDED"}
        if attempt.demo_result == "FAILURE":
            return {"state": "FAILED"}
        frappe.throw(_("The simulated payment result is invalid."), frappe.ValidationError)
    if attempt.status != "Pending":
        frappe.throw(_("The payment attempt is not available."), frappe.ValidationError)

    order = frappe.get_doc("Sales Order", attempt.sales_order)
    if order.docstatus == 1 and order.custom_ch_restaurant_status == "Awaiting Payment":
        return {"state": "PENDING"}
    if order.custom_ch_restaurant_status in {
        "Awaiting Kitchen",
        "Preparing",
        "Ready",
        "Completed",
    }:
        return {"state": "ORDER_PAYMENT_RECORDED"}
    return {"state": "ORDER_CLOSED"}


@frappe.whitelist(methods=["POST"])
def cancel_payment_attempt(sales_order, payment_attempt, actor_user):
    actor_user = _require_actor(actor_user, CASHIER_ROLES)
    if not _is_isolated_demo_environment():
        frappe.throw(_("Simulated payment attempts are available only in an isolated demo environment."))
    order = _lock_sales_order(sales_order)
    attempt = frappe.get_doc("Payment Attempt", str(payment_attempt), for_update=True)
    if attempt.sales_order != order.name or not attempt.is_simulated:
        frappe.throw(_("Simulated Payment Attempt does not belong to this order."), frappe.PermissionError)
    if attempt.status == "Cancelled":
        return _serialize_demo_attempt(attempt)
    if attempt.status == "Simulated":
        frappe.throw(_("A resolved simulated payment attempt cannot be cancelled."), frappe.ValidationError)
    if attempt.status != "Pending":
        frappe.throw(_("Only a pending simulated payment attempt can be cancelled."), frappe.ValidationError)
    if _demo_attempt_expired(attempt):
        _expire_demo_attempt(attempt.name)
        attempt.reload()
        return _serialize_demo_attempt(attempt)

    attempt.status = "Cancelled"
    attempt.demo_capability_hash = None
    attempt.resolved_at = _utc_now_naive()
    attempt.save(ignore_permissions=True)
    _record_event(
        order,
        "demo_payment_cancelled",
        attempt.name,
        actor_user,
        idempotency_key=attempt.idempotency_key,
    )
    return _serialize_demo_attempt(attempt)


@frappe.whitelist(methods=["POST"])
def simulate_card_payment_attempt(sales_order, payment_attempt, actor_user):
    actor_user = _require_actor(actor_user, CASHIER_ROLES)
    if not _is_isolated_demo_environment():
        frappe.throw(_("Card simulation is available only in an isolated demo environment."))
    order = _lock_sales_order(sales_order)
    attempt = frappe.get_doc("Payment Attempt", str(payment_attempt), for_update=True)
    if attempt.sales_order != order.name or attempt.payment_method != "Card" or not attempt.is_simulated:
        frappe.throw(_("Attempt cannot accept this result."), frappe.ValidationError)
    if attempt.status in {"Simulated", "Failed"}:
        return _serialize_demo_attempt(attempt)
    if attempt.status != "Pending":
        frappe.throw(_("Attempt cannot accept this result."), frappe.ValidationError)
    return _resolve_demo_payment_attempt(
        order,
        attempt,
        _configured_demo_payment_result(attempt.payment_method),
        actor_user,
    )


@frappe.whitelist(methods=["POST"])
def submit_demo_payment_result(payment_attempt, demo_capability):
    _require_demo_adapter_service()
    if not _is_isolated_demo_environment():
        frappe.throw(_("E-Wallet simulation is available only in an isolated demo environment."))
    attempt_name = str(payment_attempt or "").strip()
    order_name = frappe.db.get_value("Payment Attempt", attempt_name, "sales_order")
    if not order_name:
        frappe.throw(_("Payment Attempt does not exist."), frappe.DoesNotExistError)
    order = _lock_sales_order(order_name)
    attempt = frappe.get_doc("Payment Attempt", attempt_name, for_update=True)
    if attempt.sales_order != order.name or attempt.payment_method != "E-Wallet" or not attempt.is_simulated:
        frappe.throw(_("Attempt cannot accept this result."), frappe.ValidationError)
    if attempt.status in {"Cancelled", "Expired"}:
        _reject_cross_attempt_demo_capability(attempt, demo_capability)
        _verify_demo_capability(attempt, demo_capability)
    if attempt.status not in {"Pending", "Simulated", "Failed"}:
        frappe.throw(_("Attempt cannot accept this result."), frappe.ValidationError)
    if attempt.status == "Pending" and _demo_attempt_expired(attempt):
        _expire_demo_attempt(attempt.name)
        frappe.db.commit()
        frappe.throw(_("The simulated payment attempt has expired."), frappe.ValidationError)
    if attempt.status in {"Simulated", "Failed"}:
        if _demo_attempt_expired(attempt):
            frappe.throw(_("Attempt cannot accept this result."), frappe.ValidationError)
    _reject_cross_attempt_demo_capability(attempt, demo_capability)
    _verify_demo_capability(attempt, demo_capability)
    if attempt.status in {"Simulated", "Failed"}:
        return _serialize_demo_attempt(attempt)
    return _resolve_demo_payment_attempt(
        order,
        attempt,
        _configured_demo_payment_result(attempt.payment_method),
        attempt.actor_user,
    )


def _configured_demo_payment_result(payment_method):
    if not _is_isolated_demo_environment():
        frappe.throw(_("Simulated payment outcomes are available only in an isolated demo environment."))
    scenario = str(frappe.conf.get(DEMO_PAYMENT_SCENARIO_SETTING) or "").strip().lower()
    if scenario not in {"success", "failure"}:
        frappe.throw(
            _("Configure the isolated demo payment scenario as success or failure."),
            frappe.ValidationError,
        )
    if payment_method not in DEMO_PAYMENT_METHODS:
        frappe.throw(_("The payment method does not support simulated outcomes."), frappe.ValidationError)
    outcome = scenario.upper()
    return f"CARD_SIMULATED_{outcome}" if payment_method == "Card" else outcome


def _resolve_demo_payment_attempt(order, attempt, result, actor_user):
    valid_results = {
        "Card": {"CARD_SIMULATED_SUCCESS", "CARD_SIMULATED_FAILURE"},
        "E-Wallet": {"SUCCESS", "FAILURE"},
    }
    if (
        not attempt.is_simulated
        or attempt.payment_method not in valid_results
        or result not in valid_results[attempt.payment_method]
    ):
        frappe.throw(_("The simulated payment result is invalid."), frappe.ValidationError)

    result_fingerprint = hashlib.sha256(
        f"{attempt.name}|{result}".encode("utf-8")
    ).hexdigest()
    if attempt.status in {"Simulated", "Failed"}:
        if attempt.demo_result_fingerprint != result_fingerprint:
            frappe.throw(_("A conflicting result cannot overwrite a resolved attempt."), frappe.ValidationError)
        return _serialize_demo_attempt(attempt)
    if attempt.status != "Pending":
        frappe.throw(_("Only a pending simulated payment attempt can be resolved."), frappe.ValidationError)
    if _demo_attempt_expired(attempt) or _is_expired(order):
        _expire_demo_attempt(attempt.name)
        frappe.db.commit()
        frappe.throw(_("The simulated payment attempt has expired."), frappe.ValidationError)
    if order.docstatus != 1 or order.custom_ch_restaurant_status != "Awaiting Payment":
        frappe.throw(_("The order is no longer awaiting payment."), frappe.ValidationError)

    attempt.demo_result = result
    attempt.demo_result_fingerprint = result_fingerprint
    if result.endswith("FAILURE"):
        attempt.status = "Failed"
        attempt.failure_reason = "SIMULATED_DEMO_FAILURE"
        attempt.resolved_at = _utc_now_naive()
        attempt.save(ignore_permissions=True)
        _record_event(
            order,
            "simulated_payment_failed",
            f"The isolated demo scenario recorded a simulated failure. {SIMULATION_LABEL}.",
            actor_user,
            idempotency_key=attempt.idempotency_key,
        )
        return _serialize_demo_attempt(attempt)

    attempt.save(ignore_permissions=True)
    return _submit_payment_entry_operation(
        attempt,
        order,
        attempt.payment_method,
        account=_get_demo_payment_account(attempt.payment_method),
        reference_no=None,
        actor_user=actor_user,
        simulated=True,
    )


def _require_demo_adapter_service():
    expected_user = str(frappe.conf.get("crispy_haven_demo_adapter_user") or "").strip()
    if (
        not expected_user
        or expected_user == "Administrator"
        or frappe.session.user != expected_user
    ):
        frappe.throw(_("The configured Adapter service identity is required."), frappe.PermissionError)
    roles = set(frappe.get_roles(expected_user) or [])
    if FORBIDDEN_ADAPTER_SERVICE_ROLES.intersection(roles):
        frappe.throw(_("The Adapter service identity has a forbidden role."), frappe.PermissionError)
    return expected_user


def _demo_capability(attempt):
    secret = str(frappe.conf.get("crispy_haven_demo_capability_secret") or "")
    if len(secret.encode("utf-8")) < 32:
        frappe.throw(_("A test-only demo capability secret of at least 32 bytes must be configured."))
    message = f"crispy-haven-demo-v1:{attempt.name}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def _verify_demo_capability(attempt, capability):
    expected_hash = str(attempt.demo_capability_hash or "")
    supplied = str(capability or "").strip()
    supplied_hash = hashlib.sha256(supplied.encode("utf-8")).hexdigest()
    if (
        attempt.status not in {"Pending", "Simulated", "Failed"}
        or _demo_attempt_expired(attempt)
        or not expected_hash
        or not hmac.compare_digest(expected_hash, supplied_hash)
    ):
        frappe.throw(_("The demo payment capability is invalid, expired, or already revoked."), frappe.PermissionError)


def _reject_cross_attempt_demo_capability(attempt, capability):
    supplied = str(capability or "").strip()
    if not supplied:
        return
    supplied_hash = hashlib.sha256(supplied.encode("utf-8")).hexdigest()
    if hmac.compare_digest(str(attempt.demo_capability_hash or ""), supplied_hash):
        return
    other_attempt = frappe.db.get_value(
        "Payment Attempt",
        {"demo_capability_hash": supplied_hash},
        "name",
    )
    if other_attempt and other_attempt != attempt.name:
        frappe.throw(_("Attempt cannot accept this result."), frappe.ValidationError)


def _demo_attempt_expiry(order):
    raw_expiry = order.get("custom_ch_expires_at_utc")
    if not raw_expiry:
        frappe.throw(_("The Sales Order has no authoritative expiry timestamp."))
    try:
        order_expiry = datetime.fromisoformat(str(raw_expiry).replace("Z", "+00:00"))
    except ValueError:
        frappe.throw(_("The Sales Order expiry timestamp is invalid."))
    if order_expiry.tzinfo is None:
        order_expiry = order_expiry.replace(tzinfo=timezone.utc)
    expires_at = min(
        order_expiry.astimezone(timezone.utc),
        datetime.now(timezone.utc) + timedelta(minutes=10),
    )
    return _to_utc_iso(expires_at)


def _demo_attempt_expired(attempt, now=None):
    raw_expiry = attempt.get("demo_expires_at_utc")
    if not raw_expiry:
        return True
    try:
        expires_at = datetime.fromisoformat(str(raw_expiry).replace("Z", "+00:00"))
    except ValueError:
        frappe.throw(_("The simulated payment attempt expiry timestamp is invalid."))
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    now = now or datetime.now(timezone.utc)
    return now.astimezone(timezone.utc) >= expires_at.astimezone(timezone.utc)


def _expire_demo_attempt(name):
    attempt = frappe.get_doc("Payment Attempt", name, for_update=True)
    if attempt.status == "Pending" and attempt.is_simulated:
        attempt.status = "Expired"
        attempt.demo_capability_hash = None
        attempt.resolved_at = _utc_now_naive()
        attempt.save(ignore_permissions=True)
        order = frappe.get_doc("Sales Order", attempt.sales_order)
        _record_event(
            order,
            "demo_payment_expired",
            attempt.name,
            idempotency_key=attempt.idempotency_key,
        )
    return attempt


def _expire_pending_demo_attempts(order):
    attempts = frappe.get_all(
        "Payment Attempt",
        filters={"sales_order": order.name, "status": "Pending", "is_simulated": 1},
        fields=["name"],
    )
    for row in attempts:
        attempt = frappe.get_doc("Payment Attempt", row.name, for_update=True)
        if _demo_attempt_expired(attempt):
            _expire_demo_attempt(row.name)


def _serialize_demo_attempt(attempt):
    result = _serialize_payment_attempt(attempt)
    result["expires_at_utc"] = attempt.get("demo_expires_at_utc")
    result["resolved_at_utc"] = (
        _to_utc_iso(attempt.resolved_at) if attempt.get("resolved_at") else None
    )
    return result


def _get_payment_account(payment_method):
    mode_accounts = frappe.get_all(
        "Mode of Payment Account",
        filters={"parent": payment_method, "company": COMPANY},
        fields=["default_account"],
        limit_page_length=1,
    )
    account = mode_accounts[0].default_account if mode_accounts else None
    if not account:
        frappe.throw(
            _("Configure a company account for Mode of Payment {0} before accepting payment.").format(
                payment_method
            )
        )
    return account


def _get_demo_payment_account(payment_method):
    if not _is_isolated_demo_environment() or payment_method not in DEMO_PAYMENT_METHODS:
        frappe.throw(_("A demo clearing account is available only for isolated Card or E-Wallet attempts."))

    account = _get_payment_account(payment_method)
    company_abbr = frappe.db.get_value("Company", COMPANY, "abbr")
    details = frappe.db.get_value(
        "Account",
        account,
        ["account_name", "company", "account_type", "is_group", "parent_account"],
        as_dict=True,
    )
    expected_account = f"{payment_method} Clearing - {company_abbr}"
    expected_name = f"{payment_method} Clearing"
    expected_parent = f"Bank Accounts - {company_abbr}"
    if (
        not company_abbr
        or frappe.db.get_value("Mode of Payment", payment_method, "type") != "Bank"
        or not details
        or account != expected_account
        or details.account_name != expected_name
        or details.company != COMPANY
        or details.account_type != "Bank"
        or details.is_group
        or details.parent_account != expected_parent
    ):
        frappe.throw(
            _("Configure the approved isolated demo clearing account for {0}.").format(payment_method),
            frappe.ValidationError,
        )
    return account


def _submit_payment_entry_operation(
    attempt,
    sales_order,
    payment_method,
    account,
    reference_no,
    actor_user,
    simulated=False,
):
    if simulated and (
        not _is_isolated_demo_environment()
        or payment_method not in DEMO_PAYMENT_METHODS
        or not attempt.is_simulated
    ):
        frappe.throw(_("Simulated Payment Entries are restricted to isolated demo attempts."), frappe.PermissionError)

    operation_key = f"{attempt.accounting_operation_id}:{int(attempt.accounting_retry_count or 0)}"
    existing_entry = _find_payment_entry_for_operation(operation_key)
    if existing_entry:
        if simulated:
            return _finalize_simulated_payment_entry(
                attempt,
                sales_order,
                existing_entry,
                account,
                actor_user,
            )
        return _finalize_payment_entry(attempt, sales_order, existing_entry, actor_user)

    try:
        payment_entry = get_payment_entry(
            "Sales Order",
            sales_order.name,
            party_amount=flt(attempt.amount),
            party_type="Customer",
            payment_type="Receive",
            bank_account=account,
        )
        payment_entry.mode_of_payment = payment_method
        payment_entry.reference_no = (
            f"SIMULATED-{attempt.name}" if simulated else reference_no or None
        )
        payment_entry.reference_date = nowdate()
        payment_entry.custom_ch_payment_attempt = attempt.name
        payment_entry.custom_ch_payment_operation_key = operation_key
        if simulated:
            payment_entry.custom_ch_demo_payment = 1
            payment_entry.remarks = SIMULATION_LABEL
        payment_entry.insert(ignore_permissions=True)
        payment_entry.submit()
        payment_entry.reload()
        if simulated:
            return _finalize_simulated_payment_entry(
                attempt,
                sales_order,
                payment_entry,
                account,
                actor_user,
            )
        return _finalize_payment_entry(attempt, sales_order, payment_entry, actor_user)
    except Exception as exc:
        try:
            attempt.reload()
            operation_entry = _find_payment_entry_for_operation(operation_key)
            if operation_entry and operation_entry.docstatus == 1:
                attempt.status = "Outcome Unknown"
                attempt.failure_reason = "A submitted Payment Entry exists but final verification did not complete."
            elif _is_confirmed_non_commit_exception(exc):
                attempt.status = "Failed"
                attempt.failure_reason = f"CONFIRMED_NON_COMMIT: {str(exc)[:400]}"
            else:
                attempt.status = "Outcome Unknown"
                attempt.failure_reason = str(exc)[:500]
            attempt.save(ignore_permissions=True)
            if attempt.status in ("Outcome Unknown", "Retry Exhausted"):
                _record_event(
                    sales_order,
                    "payment_outcome_unknown",
                    f"Payment Attempt {attempt.name} requires manual reconciliation: {attempt.failure_reason or 'unresolved outcome'}",
                    actor_user,
                    idempotency_key=attempt.idempotency_key,
                )
                _notify_reconciliation_user(
                    sales_order,
                    "payment_outcome_unknown",
                    f"Payment Attempt {attempt.name} requires Business Owner reconciliation.",
                )
            frappe.db.commit()
        except Exception:
            frappe.db.rollback()
        raise


def _is_confirmed_non_commit_exception(exc):
    # Only explicit database deadlock responses are treated as definitive
    # non-commit. Timeouts, connection loss, generic 5xx, and validation errors
    # remain UNKNOWN and never consume an automatic retry.
    return exc.__class__.__name__ in {"QueryDeadlockError", "DeadlockError"} or bool(
        re.search(r"\b(?:QueryDeadlockError|Deadlock)\b", str(exc), re.IGNORECASE)
    )


def _get_operation_key_records(doctype, fieldname, operation_key):
    rows = frappe.get_all(
        doctype,
        filters={fieldname: operation_key},
        fields=["name", "docstatus"],
        limit_page_length=100,
    )
    if not rows:
        return []
    if len(rows) > 1:
        frappe.throw(
            _("Multiple {0} records share acceptance operation key {1}.").format(doctype, operation_key),
            frappe.ValidationError,
        )
    return [frappe.get_doc(doctype, rows[0]["name"])]


def _find_stock_entry_for_operation(operation_key):
    records = _get_operation_key_records(
        "Stock Entry",
        "custom_ch_stock_operation_key",
        operation_key,
    )
    if not records:
        return None
    issue = records[0]
    if issue.docstatus == 0:
        frappe.throw(
            _("A Draft Stock Entry exists for this acceptance operation. Reconciliation is required."),
            frappe.ValidationError,
        )
    if issue.docstatus == 2:
        frappe.throw(
            _("A Cancelled Stock Entry exists for this acceptance operation. Reconciliation is required."),
            frappe.ValidationError,
        )
    if issue.docstatus != 1:
        frappe.throw(_("The Stock Entry operation state is invalid."), frappe.ValidationError)
    return issue


def _find_sales_invoice_for_operation(operation_key):
    records = _get_operation_key_records(
        "Sales Invoice",
        "custom_ch_sales_invoice_operation_key",
        operation_key,
    )
    if not records:
        return None
    invoice = records[0]
    if invoice.docstatus == 0:
        frappe.throw(
            _("A Draft Sales Invoice exists for this acceptance operation. Reconciliation is required."),
            frappe.ValidationError,
        )
    if invoice.docstatus == 2:
        frappe.throw(
            _("A Cancelled Sales Invoice exists for this acceptance operation. Reconciliation is required."),
            frappe.ValidationError,
        )
    if invoice.docstatus != 1:
        frappe.throw(_("The Sales Invoice operation state is invalid."), frappe.ValidationError)
    return invoice


def _verify_material_issue(issue, order, stock_items):
    if not issue or issue.docstatus != 1:
        return "The Material Issue is not submitted."
    if getattr(issue, "stock_entry_type", None) != "Material Issue":
        return "The Stock Entry type is not Material Issue."
    if getattr(issue, "purpose", None) != "Material Issue":
        return "The Stock Entry purpose is not Material Issue."
    if issue.company != order.company:
        return "The Stock Entry company does not match the Sales Order."
    if getattr(issue, "from_warehouse", None) != WAREHOUSE:
        return "The Stock Entry warehouse does not match the operational warehouse."
    if getattr(issue, "custom_ch_sales_order", None) != order.name:
        return "The Stock Entry is not associated with the Sales Order."

    expected = {}
    for item in stock_items:
        expected[item.item_code] = flt(expected.get(item.item_code, 0)) + flt(item.qty)

    actual = {}
    for row in issue.items:
        if getattr(row, "s_warehouse", None) != WAREHOUSE:
            return "A Stock Entry line uses an unexpected warehouse."
        actual[row.item_code] = flt(actual.get(row.item_code, 0)) + flt(row.qty)
    if actual != expected:
        return "Stock Entry item codes or quantities do not match the Sales Order."

    ledger = frappe.get_all(
        "Stock Ledger Entry",
        filters={
            "voucher_type": "Stock Entry",
            "voucher_no": issue.name,
            "warehouse": WAREHOUSE,
        },
        fields=["item_code", "actual_qty"],
        limit_page_length=100,
    )
    ledger_actual = {}
    for row in ledger:
        ledger_actual[row.item_code] = flt(ledger_actual.get(row.item_code, 0)) + flt(row.actual_qty)
    ledger_expected = {code: -qty for code, qty in expected.items()}
    if ledger_actual != ledger_expected:
        return "The submitted Stock Entry has no exact matching stock-ledger effect."
    return None


def _verify_sales_invoice(invoice, order, demo_order):
    if not invoice or invoice.docstatus != 1:
        return "The Sales Invoice is not submitted."
    if getattr(invoice, "update_stock", None) != 0:
        return "The Sales Invoice does not set update_stock=0."
    if invoice.customer != order.customer or invoice.company != order.company:
        return "The Sales Invoice customer or company does not match the Sales Order."

    expected_items = {}
    for item in order.items:
        expected_items[item.item_code] = flt(expected_items.get(item.item_code, 0)) + flt(item.qty)
    actual_items = {}
    for row in invoice.items:
        actual_items[row.item_code] = flt(actual_items.get(row.item_code, 0)) + flt(row.qty)
    if actual_items != expected_items:
        return "Sales Invoice item codes or quantities do not match the Sales Order."

    if flt(invoice.grand_total) <= 0:
        return "The Sales Invoice has an invalid total."
    attempt_name = getattr(order, "custom_ch_payment_attempt", None)
    attempt = frappe.get_doc("Payment Attempt", attempt_name) if attempt_name else None
    expected_total = flt(attempt.amount) if attempt else flt(order.grand_total)
    if flt(invoice.grand_total) != expected_total:
        return "The Sales Invoice total does not match the confirmed payment amount."
    if attempt and attempt.discount_type in ("SENIOR", "PWD"):
        precision = invoice.precision("grand_total")
        if (
            invoice.get("custom_ch_discount_type") != attempt.discount_type
            or invoice.get("custom_ch_discount_id_number") != attempt.discount_id_number
            or flt(invoice.get("custom_ch_vat_exempt_sales"), precision)
            != flt(attempt.vat_exempt_sales, precision)
            or flt(invoice.get("custom_ch_discount_amount"), precision)
            != flt(attempt.discount_amount, precision)
            or flt(invoice.get("net_total"), precision)
            != flt(attempt.vat_exempt_sales, precision)
            or flt(invoice.get("discount_amount"), precision)
            != flt(attempt.discount_amount, precision)
            or not invoice.get("custom_ch_discount_id_verified")
            or invoice.get("custom_ch_discount_verified_by") != attempt.discount_verified_by
            or invoice.get("custom_ch_discount_verified_at") != attempt.discount_verified_at
            or flt(invoice.get("total_taxes_and_charges"), precision) != 0
            or getattr(invoice, "taxes", None)
        ):
            return "The Sales Invoice does not preserve the approved VAT-exempt Senior/PWD discount."
    elif attempt and attempt.discount_type != "NONE":
        return "The Payment Attempt has an unsupported discount type."
    if flt(invoice.grand_total) != expected_total:
        return "The Sales Invoice total does not match the Sales Order payment amount."
    if flt(invoice.outstanding_amount, invoice.precision("outstanding_amount")) != 0:
        return "The Sales Invoice has nonzero outstanding amount."
    if bool(getattr(invoice, "custom_ch_demo_payment", 0)) != bool(demo_order):
        return "The Sales Invoice simulation marker does not match the Sales Order."
    if not _invoice_has_reconciled_advance(invoice, order.name):
        return "The Sales Invoice does not contain the verified advance Payment Entry allocation."
    return None


@frappe.whitelist(methods=["POST"])
def accept_order(sales_order, actor_user):
    _require_actor(actor_user, KITCHEN_ROLES)
    order = _lock_sales_order(sales_order)
    stock_items = [item for item in order.items if item.is_stock_item]
    if order.custom_ch_restaurant_status in ("Preparing", "Ready", "Completed"):
        if order.custom_ch_stock_entry:
            return _serialize_order(order)
        if (
            not stock_items
            and order.custom_ch_sales_invoice
            and order.get("custom_ch_material_issue_status") == "Not Required"
        ):
            return _serialize_order(order)
    if order.docstatus != 1 or order.custom_ch_restaurant_status != "Awaiting Kitchen":
        frappe.throw(_("This order is not eligible for Kitchen acceptance."))

    demo_order = bool(order.custom_ch_demo_payment)
    if demo_order:
        if not _is_isolated_demo_environment():
            frappe.throw(_("A simulated payment cannot release an order outside an isolated demo environment."))
    if _sales_order_advance_amount(order.name) < flt(order.grand_total):
        frappe.throw(_("Kitchen can accept only an order with a verified ERPNext advance."))

    acceptance_key = f"{order.name}:acceptance"
    material_issue_key = f"{order.name}:material-issue"
    sales_invoice_key = f"{order.name}:sales-invoice"
    frappe.db.savepoint("crispy_haven_accept_order")
    order.db_set(
        {
            "custom_ch_acceptance_operation_key": acceptance_key,
            "custom_ch_acceptance_status": "In Progress",
            "custom_ch_material_issue_status": "Pending" if stock_items else "Not Required",
            "custom_ch_sales_invoice_status": "Pending",
            "custom_ch_acceptance_attempt_count": int(order.get("custom_ch_acceptance_attempt_count") or 0) + 1,
        },
        update_modified=False,
    )

    try:
        issue = None
        if stock_items:
            issue = _find_stock_entry_for_operation(material_issue_key)
            if not issue:
                _assert_full_reservation(order)
                issue = frappe.get_doc(
                    {
                        "doctype": "Stock Entry",
                        "stock_entry_type": "Material Issue",
                        "purpose": "Material Issue",
                        "company": order.company,
                        "from_warehouse": WAREHOUSE,
                        "custom_ch_sales_order": order.name,
                        "custom_ch_stock_operation_key": material_issue_key,
                    }
                )
                for item in stock_items:
                    issue.append(
                        "items",
                        {
                            "item_code": item.item_code,
                            "qty": item.qty,
                            "s_warehouse": WAREHOUSE,
                            "custom_ch_sales_order_item": item.name,
                        },
                    )
                issue.insert(ignore_permissions=True)
                issue.submit()
                issue.reload()

            material_issue_error = _verify_material_issue(issue, order, stock_items)
            if material_issue_error:
                frappe.throw(
                    _("Material Issue reconciliation failed: {0}").format(material_issue_error),
                    frappe.ValidationError,
                )
            order.db_set(
                {"custom_ch_material_issue_status": "Verified"},
                update_modified=False,
            )

            remaining = frappe.get_all(
                "Stock Reservation Entry",
                filters={"voucher_type": "Sales Order", "voucher_no": order.name, "docstatus": 1},
                fields=["name"],
            )
            if remaining:
                _cancel_order_stock_reservations(order, remaining)
            remaining = frappe.get_all(
                "Stock Reservation Entry",
                filters={"voucher_type": "Sales Order", "voucher_no": order.name, "docstatus": 1},
                fields=["name"],
                limit_page_length=1,
            )
            if remaining:
                frappe.throw(_("ERPNext did not fully reconcile the Sales Order reservations."))
        elif _find_stock_entry_for_operation(material_issue_key):
            frappe.throw(
                _("A non-stock order cannot have a Kitchen Material Issue."),
                frappe.ValidationError,
            )

        invoice = _find_sales_invoice_for_operation(sales_invoice_key)
        if not invoice:
            invoice = _prepare_sales_invoice(order.name, demo_order, sales_order_doc=order)
            invoice.custom_ch_sales_invoice_operation_key = sales_invoice_key
            invoice.insert(ignore_permissions=True)
            invoice.flags.ignore_permissions = True
            invoice.submit()
            invoice.reload()

        invoice_error = _verify_sales_invoice(invoice, order, demo_order)
        if invoice_error:
            frappe.throw(
                _("Sales Invoice reconciliation failed: {0}").format(invoice_error),
                frappe.ValidationError,
            )
        order.db_set(
            {"custom_ch_sales_invoice_status": "Verified"},
            update_modified=False,
        )

        if order.custom_ch_payment_attempt:
            attempt = frappe.get_doc("Payment Attempt", order.custom_ch_payment_attempt)
            attempt.sales_invoice = invoice.name
            attempt.save(ignore_permissions=True)

        accepted_at = _utc_now_naive()
        order.db_set(
            {
                "custom_ch_restaurant_status": "Preparing",
                "custom_ch_kitchen_accepted_at": accepted_at,
                "custom_ch_kitchen_accepted_by": actor_user,
                "custom_ch_stock_entry": issue.name if issue else None,
                "custom_ch_sales_invoice": invoice.name,
                "custom_ch_acceptance_status": "Completed",
            },
            update_modified=False,
        )
        acceptance_detail = (
            f"Kitchen acceptance reconciled Material Issue {issue.name} and Sales Invoice {invoice.name}."
            if issue
            else f"Kitchen acceptance verified Sales Invoice {invoice.name}; no Material Issue was required for this non-stock order."
        )
        _record_event(
            order,
            "kitchen_accepted",
            acceptance_detail,
            actor_user,
        )
        order.reload()
        return _serialize_order(order)
    except Exception as exc:
        failure_detail = (
            f"Kitchen acceptance requires authoritative reconciliation: "
            f"{type(exc).__name__}: {str(exc)[:500]}"
        )
        if _is_isolated_demo_environment():
            frames = traceback.extract_tb(exc.__traceback__)
            frame_summary = " > ".join(f"{frame.name}:{frame.lineno}" for frame in frames)
            failure_detail = f"{failure_detail} [isolated trace: {frame_summary}]"
        try:
            frappe.db.rollback(save_point="crispy_haven_accept_order")
            order.reload()
            order.db_set(
                {
                    "custom_ch_acceptance_status": "Outcome Unknown",
                    "custom_ch_material_issue_status": (
                        "Verified"
                        if order.get("custom_ch_material_issue_status") == "Verified"
                        else "Outcome Unknown"
                    ),
                    "custom_ch_sales_invoice_status": (
                        "Verified"
                        if order.get("custom_ch_sales_invoice_status") == "Verified"
                        else "Outcome Unknown"
                    ),
                },
                update_modified=False,
            )
            _record_event(
                order,
                "kitchen_acceptance_outcome_unknown",
                failure_detail,
                actor_user,
            )
            _notify_reconciliation_user(
                order,
                "kitchen_acceptance_outcome_unknown",
                "Kitchen acceptance requires Business Owner reconciliation.",
            )
            frappe.db.commit()
        except Exception:
            frappe.db.rollback()
        raise


@frappe.whitelist(methods=["POST"])
def reject_order(sales_order, reason, idempotency_key, actor_user):
    _require_actor(actor_user, KITCHEN_ROLES)
    order = _lock_sales_order(sales_order)
    _check_order_read_permission(order)
    reason, key_hash, payload_hash = _validate_order_transition_request(
        order, "reject", reason, idempotency_key
    )
    replay = _find_order_transition_replay(
        order, "kitchen_rejected", key_hash, payload_hash
    )
    if replay:
        return replay
    if order.docstatus != 1 or order.custom_ch_restaurant_status != "Awaiting Kitchen":
        frappe.throw(_("The order cannot be rejected in its current state."), frappe.ValidationError)
    advance_amount = _sales_order_advance_amount(order.name)

    if advance_amount <= 0:
        _cancel_active_order_stock_reservations(order)
    order.db_set(
        {
            "custom_ch_restaurant_status": "Rejected",
            "custom_ch_kitchen_rejected_at": _utc_now_naive(),
            "custom_ch_kitchen_rejected_by": actor_user,
            "custom_ch_kitchen_rejection_reason": reason,
        },
        update_modified=False,
    )
    if advance_amount > 0:
        previous_stock_bins = {
            (item.item_code, item.warehouse)
            for item in order.items
            if item.is_stock_item and item.warehouse
        }
        order.flags.ignore_permissions = True
        reservations = frappe.get_all(
            "Stock Reservation Entry",
            filters={
                "voucher_type": "Sales Order",
                "voucher_no": order.name,
                "docstatus": 1,
            },
            fields=["name"],
        )
        if reservations:
            _cancel_order_stock_reservations(order, reservations)
        _refresh_order_reserved_quantities(order, previous_stock_bins)
    else:
        order.flags.ch_cancellation_reason = "kitchen_rejection"
        order.flags.ignore_permissions = True
        order.cancel()
    event = _record_event(
        order,
        "kitchen_rejected",
        {
            "reason": reason,
            "submitted_advance_amount": advance_amount,
            "payment_reconciliation_required": advance_amount > 0,
            "idempotency_key_hash": key_hash,
            "payload_hash": payload_hash,
        },
        actor_user,
    )
    return {
        "order_id": order.name,
        "status": "Rejected",
        "updated_at": event["occurred_at_utc"],
    }


@frappe.whitelist(methods=["POST"])
def update_checklist(sales_order, checklist_item, is_complete, actor_user):
    _require_actor(actor_user, KITCHEN_ROLES)
    order = _lock_sales_order(sales_order)
    if (
        order.set_warehouse != WAREHOUSE
        or order.docstatus != 1
        or order.custom_ch_restaurant_status != "Preparing"
    ):
        frappe.throw(_("Kitchen checklists can only be updated while an order is preparing."))

    task = frappe.get_doc("Kitchen Checklist Item", checklist_item)
    if (
        task.sales_order != order.name
        or task.sales_order_item not in {item.name for item in order.items}
    ):
        frappe.throw(_("Checklist item does not belong to this order."), frappe.DoesNotExistError)
    requested_completion = _parse_checklist_completion(is_complete)
    if int(task.is_complete) == requested_completion:
        return _serialize_checklist(task)

    previous_completion = bool(task.is_complete)
    task.is_complete = requested_completion
    task.completed_by = actor_user if requested_completion else None
    task.completed_at = _utc_now_naive() if requested_completion else None
    task.save(ignore_permissions=True)
    _record_event(
        order,
        "kitchen_checklist_updated",
        {
            "checklist_item": task.name,
            "sales_order_item": task.sales_order_item,
            "was_complete": previous_completion,
            "is_complete": bool(requested_completion),
        },
        actor_user,
    )
    return _serialize_checklist(task)


@frappe.whitelist(methods=["POST"])
def mark_ready(sales_order, actor_user):
    _require_actor(actor_user, KITCHEN_ROLES)
    order = _lock_sales_order(sales_order)
    if order.docstatus != 1 or order.custom_ch_restaurant_status != "Preparing":
        frappe.throw(_("Only a preparing order can become READY."))
    _validate_checklists_complete(order)
    order.db_set("custom_ch_restaurant_status", "Ready", update_modified=False)
    _record_event(order, "ready", "All required item checklists are complete.", actor_user)
    order.reload()
    return _serialize_order(order)


@frappe.whitelist(methods=["POST"])
def complete_order(sales_order, actor_user):
    _require_actor(actor_user, CASHIER_ROLES)
    order = _lock_sales_order(sales_order)
    if order.docstatus != 1 or order.custom_ch_restaurant_status != "Ready":
        frappe.throw(_("Only a READY order can be completed by the Cashier."))
    if not order.custom_ch_sales_invoice:
        frappe.throw(_("A submitted Sales Invoice is required before Cashier completion."))
    invoice = frappe.get_doc("Sales Invoice", order.custom_ch_sales_invoice)
    if invoice.docstatus != 1:
        frappe.throw(_("A submitted Sales Invoice is required before Cashier completion."))
    if not _invoice_has_reconciled_advance(invoice, order.name):
        frappe.throw(_("A verified ERPNext advance allocated to the Sales Invoice is required before handover."))
    if flt(invoice.outstanding_amount, invoice.precision("outstanding_amount")) > 0:
        frappe.throw(_("The Sales Invoice must be fully reconciled before handover."))

    order.db_set("custom_ch_restaurant_status", "Completed", update_modified=False)
    _record_event(order, "completed", "Cashier completed and handed over the order.", actor_user)
    order.reload()
    return _serialize_order(order)


@frappe.whitelist(methods=["POST"])
def refund_order(sales_order, reason, idempotency_key, confirm_full_refund, actor_user):
    actor_user = _require_actor(actor_user, CASHIER_ROLES)
    reason = str(reason or "").strip()
    idempotency_key = str(idempotency_key or "").strip()
    if not reason or len(reason) > 500:
        frappe.throw(_("A refund reason from 1 to 500 characters is required."))
    if not PAYMENT_IDEMPOTENCY_RE.fullmatch(idempotency_key):
        frappe.throw(_("A valid refund idempotency key is required."))
    if str(confirm_full_refund).lower() not in ("1", "true"):
        frappe.throw(_("Explicit confirmation of the full refund is required."))

    order = _lock_sales_order(sales_order)
    _check_order_read_permission(order)
    if order.docstatus != 1 or order.custom_ch_restaurant_status != "Completed":
        frappe.throw(_("Only completed orders are eligible for a full refund."), frappe.ValidationError)
    if not order.custom_ch_sales_invoice:
        frappe.throw(_("A submitted Sales Invoice is required before refunding."))

    invoice = frappe.get_doc("Sales Invoice", order.custom_ch_sales_invoice)
    attempt_name = order.get("custom_ch_payment_attempt")
    if (
        invoice.docstatus != 1
        or invoice.is_return
        or invoice.company != order.company
        or invoice.customer != order.customer
        or flt(invoice.grand_total) <= 0
        or flt(invoice.outstanding_amount, invoice.precision("outstanding_amount")) != 0
        or not attempt_name
        or not _invoice_has_reconciled_advance(invoice, order.name)
    ):
        frappe.throw(_("The original Sales Invoice is not fully paid and verifiable for refund."), frappe.ValidationError)

    attempt = frappe.get_doc("Payment Attempt", attempt_name)
    if attempt.is_simulated and not _is_isolated_demo_environment():
        frappe.throw(_("A simulated payment cannot be refunded outside an isolated demo environment."))
    refund_account = (
        _get_demo_payment_account(attempt.payment_method)
        if attempt.is_simulated
        else _get_payment_account(attempt.payment_method)
    )
    refund_operation_key = hashlib.sha256(
        f"{order.name}|full-refund|{idempotency_key}".encode("utf-8")
    ).hexdigest()
    request_hash = _refund_request_fingerprint(
        order, invoice, attempt, reason, actor_user, confirm_full_refund
    )
    existing_refund = _find_sales_return_for_operation(refund_operation_key)
    record_audit_event = not existing_refund
    if existing_refund:
        if existing_refund.get("custom_ch_refund_request_hash") != request_hash:
            frappe.throw(_("The refund idempotency key was already used for a different request."))
        credit_note = existing_refund
    else:
        previous_returns = frappe.get_all(
            "Sales Invoice",
            filters={"return_against": invoice.name, "is_return": 1},
            fields=["name", "docstatus"],
            limit_page_length=2,
        )
        if previous_returns:
            frappe.throw(_("A refund or credit note already exists for this invoice; reconciliation is required."))
        credit_note = make_sales_return(invoice.name)
        credit_note.set("advances", [])
        credit_note.custom_ch_refund_operation_key = refund_operation_key
        credit_note.custom_ch_refund_request_hash = request_hash
        credit_note.custom_ch_demo_payment = 1 if attempt.is_simulated else 0
        credit_note.update_stock = 0
        if attempt.is_simulated:
            credit_note.remarks = SIMULATION_LABEL
        credit_note.insert(ignore_permissions=True)
        credit_note.flags.ignore_permissions = True
        credit_note.submit()
        credit_note.reload()

    refund_invoice_error = _verify_full_refund_invoice(credit_note, invoice)
    if refund_invoice_error:
        frappe.throw(
            _("Full refund credit-note verification failed: {0}").format(refund_invoice_error),
            frappe.ValidationError,
        )

    payment_operation_key = f"refund:{refund_operation_key}:payment"
    payment_entry = _find_payment_entry_for_operation(payment_operation_key)
    if not payment_entry:
        payment_entry = get_payment_entry(
            "Sales Invoice",
            credit_note.name,
            party_type="Customer",
            payment_type="Pay",
            bank_account=refund_account,
        )
        payment_entry.mode_of_payment = attempt.payment_method
        payment_entry.reference_no = (
            f"SIMULATED-REFUND-{attempt.name}"
            if attempt.is_simulated
            else f"REFUND-{attempt.name}"
        )
        payment_entry.reference_date = nowdate()
        payment_entry.custom_ch_payment_attempt = attempt.name
        payment_entry.custom_ch_payment_operation_key = payment_operation_key
        payment_entry.custom_ch_demo_payment = 1 if attempt.is_simulated else 0
        payment_entry.remarks = (
            SIMULATION_LABEL
            if attempt.is_simulated
            else f"Full refund of {invoice.name}: {reason}"
        )
        payment_entry.insert(ignore_permissions=True)
        payment_entry.flags.ignore_permissions = True
        payment_entry.submit()
        payment_entry.reload()
        record_audit_event = True

    refund_payment_error = _verify_refund_payment_entry(
        payment_entry, credit_note, order, attempt, refund_account
    )
    if refund_payment_error:
        frappe.throw(
            _("Full refund payment verification failed: {0}").format(refund_payment_error),
            frappe.ValidationError,
        )
    credit_note.reload()
    if flt(credit_note.outstanding_amount, credit_note.precision("outstanding_amount")) != 0:
        frappe.throw(_("The refund credit note remains unpaid."), frappe.ValidationError)

    if record_audit_event:
        _record_event(
            order,
            "refund_completed",
            {
                "reason": reason,
                "idempotency_key_hash": hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest(),
                "sales_invoice": invoice.name,
                "credit_note": credit_note.name,
                "payment_entry": payment_entry.name,
                "amount": abs(flt(invoice.grand_total)),
                "currency": invoice.currency,
                "simulated": bool(attempt.is_simulated),
            },
            actor_user,
        )
    order.reload()
    result = _serialize_order(order)
    result["payment_status"] = "REFUNDED"
    result["refund"] = {
        "credit_note": credit_note.name,
        "payment_entry": payment_entry.name,
        "amount": abs(flt(invoice.grand_total)),
        "currency": invoice.currency,
        "simulated": bool(attempt.is_simulated),
        "simulation_label": SIMULATION_LABEL if attempt.is_simulated else None,
    }
    result["replayed"] = not record_audit_event
    return result


@frappe.whitelist(methods=["POST"])
def void_order(sales_order, reason, idempotency_key, actor_user):
    _require_actor(actor_user, CASHIER_ROLES)
    order = _lock_sales_order(sales_order)
    _check_order_read_permission(order)
    reason, key_hash, payload_hash = _validate_order_transition_request(
        order, "void", reason, idempotency_key
    )
    replay = _find_order_transition_replay(order, "voided", key_hash, payload_hash)
    if replay:
        return replay
    if order.docstatus != 1 or order.custom_ch_restaurant_status not in (
        "Awaiting Payment",
        "Awaiting Kitchen",
    ):
        frappe.throw(_("The order cannot be voided in its current state."), frappe.ValidationError)
    if order.custom_ch_stock_entry or order.custom_ch_sales_invoice:
        frappe.throw(_("An order cannot be voided after Kitchen acceptance."))
    _assert_cancellation_has_no_submitted_advance(order)

    _cancel_active_order_stock_reservations(order)
    order.db_set("custom_ch_restaurant_status", "Voided", update_modified=False)
    order.flags.ch_cancellation_reason = "cashier_void"
    order.flags.ignore_permissions = True
    order.cancel()
    event = _record_event(
        order,
        "voided",
        {
            "reason": reason,
            "idempotency_key_hash": key_hash,
            "payload_hash": payload_hash,
        },
        actor_user,
    )
    return {
        "order_id": order.name,
        "status": "Voided",
        "updated_at": event["occurred_at_utc"],
    }


@frappe.whitelist(methods=["POST"])
def modify_order(sales_order, items, actor_user):
    _require_actor(actor_user, CASHIER_ROLES)
    if isinstance(items, str):
        items = frappe.parse_json(items)
    stock_by_item = _validate_requested_items(items)
    order = _lock_sales_order(sales_order)
    if order.docstatus != 1 or order.custom_ch_restaurant_status not in (
        "Awaiting Payment",
        "Awaiting Kitchen",
    ):
        frappe.throw(_("An order cannot be modified after Kitchen acceptance."))
    if order.custom_ch_stock_entry or order.custom_ch_sales_invoice:
        frappe.throw(_("An order cannot be modified after Kitchen acceptance or invoicing."))

    old_total = flt(order.grand_total, order.precision("grand_total"))
    has_real_advance = _sales_order_advance_amount(order.name) > 0
    if order.custom_ch_restaurant_status == "Awaiting Kitchen" and not has_real_advance:
        if not (order.custom_ch_demo_payment and _is_isolated_demo_environment()):
            frappe.throw(_("The order payment state is not verified; modification is blocked."))

    current_items = sorted(
        (row.item_code, flt(row.qty), row.warehouse, bool(row.reserve_stock))
        for row in order.items
    )
    requested_items = sorted(
        (row["item_code"], flt(row["qty"]), WAREHOUSE, stock_by_item[row["item_code"]])
        for row in items
    )
    if current_items == requested_items:
        return _serialize_order(order)

    incomplete = frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": order.name, "is_complete": 1},
        fields=["name"],
        limit_page_length=1,
    )
    if incomplete:
        frappe.throw(_("An order with completed Kitchen checklist items cannot be modified."))

    previous_stock_bins = {
        (row.item_code, row.warehouse)
        for row in order.items
        if row.is_stock_item and row.warehouse
    }
    _cancel_active_order_stock_reservations(order)
    order.set("items", [])
    for requested in items:
        order.append(
            "items",
            {
                "item_code": requested["item_code"],
                "qty": flt(requested["qty"]),
                "warehouse": WAREHOUSE,
                "reserve_stock": 1 if stock_by_item[requested["item_code"]] else 0,
                "delivery_date": order.delivery_date,
            },
        )
    order.flags.ch_order_modification = True
    order.set_missing_values()
    order.calculate_taxes_and_totals()
    new_total = flt(order.grand_total, order.precision("grand_total"))
    if (has_real_advance or order.custom_ch_demo_payment) and new_total != old_total:
        frappe.throw(_("Paid orders may only be modified when the payable total remains unchanged."))

    order.flags.ignore_permissions = True
    order.flags.ignore_validate_update_after_submit = True
    order.save(ignore_permissions=True)
    _refresh_order_reserved_quantities(order, previous_stock_bins)
    order._create_stock_reservation_entries(notify=False)
    _assert_full_reservation(order)
    _replace_uncompleted_checklists(order)
    _record_event(order, "modified", "Cashier modified order items before Kitchen acceptance.", actor_user)
    order.reload()
    return _serialize_order(order)


@frappe.whitelist(methods=["GET"])
def get_application_admin_overview():
    """Return a deliberately limited operational summary to the dedicated app-admin role."""
    user = str(frappe.session.user or "").strip()
    if not user or user in {"Guest", "Administrator"}:
        frappe.throw(_("Application administrator access is required."), frappe.PermissionError)
    if frappe.db.get_value("User", user, "enabled") != 1:
        frappe.throw(_("Application administrator access is required."), frappe.PermissionError)
    user_roles = set(frappe.get_roles(user) or [])
    effective_roles = user_roles - {"All", "Guest"}
    if effective_roles != {"Crispy Haven Application Admin"}:
        frappe.throw(_("Application administrator access is required."), frappe.PermissionError)

    statuses = ("Awaiting Payment", "Awaiting Kitchen", "Preparing", "Ready", "Completed", "Voided", "Expired", "Rejected")
    application_order_filters = {
        "custom_ch_client_ref": ["is", "set"],
        "custom_ch_public_order_ref": ["is", "set"],
        "docstatus": ["in", [1, 2]],
        "company": COMPANY,
        "set_warehouse": WAREHOUSE,
    }
    order_counts = {
        status: frappe.db.count(
            "Sales Order",
            {**application_order_filters, "custom_ch_restaurant_status": status},
        )
        for status in statuses
    }
    payment_counts = {}
    if frappe.db.exists("DocType", "Payment Attempt"):
        for status in ("Initiated", "Pending", "Confirmed", "Simulated", "Failed", "Outcome Unknown", "Retry Exhausted", "Cancelled", "Expired"):
            payment_counts[status] = frappe.db.count("Payment Attempt", {"status": status})

    recent = frappe.get_all(
        "Sales Order",
        filters=application_order_filters,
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
    return {
        "generatedAt": frappe.utils.now_datetime().isoformat(),
        "orders": {"total": sum(order_counts.values()), "byStatus": order_counts},
        "paymentAttempts": payment_counts,
        "recentOrders": [
            {
                "publicReference": row.get("custom_ch_public_order_ref") or "—",
                "status": row.get("custom_ch_restaurant_status") or "—",
                "date": str(row.get("transaction_date") or ""),
                "total": row.get("grand_total"),
                "currency": row.get("currency"),
            }
            for row in recent
        ],
    }


@frappe.whitelist(methods=["GET"])
def get_adapter_roles():
    user = frappe.session.user
    if (
        not user
        or user == "Guest"
        or frappe.db.get_value("User", user, "enabled") != 1
    ):
        frappe.throw(_("Authentication is required."), frappe.PermissionError)
    return frappe.get_roles(user)


@frappe.whitelist(methods=["GET"])
def list_orders(actor_user, status=None, created_from=None, created_to=None,
                public_order_number=None, cursor=None, limit=20):
    _require_actor(actor_user, CASHIER_ROLES)
    page_size = _parse_page_size(limit, "Order query")
    created_from_value = (
        _parse_utc_query_datetime(created_from, "createdFrom")
        if created_from is not None
        else None
    )
    created_to_value = (
        _parse_utc_query_datetime(created_to, "createdTo")
        if created_to is not None
        else None
    )
    filters = [
        ["custom_ch_client_ref", "is", "set"],
        ["custom_ch_public_order_ref", "is", "set"],
        ["docstatus", "in", [1, 2]],
        ["company", "=", COMPANY],
        ["set_warehouse", "=", WAREHOUSE],
    ]
    if status is not None:
        status = str(status).strip()
        if status not in ORDER_QUERY_STATUSES:
            frappe.throw(_("Order query status is invalid."), frappe.ValidationError)
        filters.append(["custom_ch_restaurant_status", "=", status])
    if created_from_value is not None:
        filters.append(["creation", ">=", created_from_value])
    if created_to_value is not None:
        filters.append(["creation", "<", created_to_value])
    if created_from_value is not None and created_to_value is not None:
        if created_from_value >= created_to_value:
            frappe.throw(_("Order query created-at range is invalid."), frappe.ValidationError)
    if public_order_number is not None:
        public_order_number = str(public_order_number).strip()
        if not public_order_number or len(public_order_number) > 128:
            frappe.throw(_("Order query publicOrderNumber is invalid."), frappe.ValidationError)
        filters.append(["custom_ch_public_order_ref", "=", public_order_number])

    cursor_scope = _bound_cursor_scope(
        "order-query",
        status=status,
        created_from=created_from_value.isoformat() if created_from_value else None,
        created_to=created_to_value.isoformat() if created_to_value else None,
        public_order_number=public_order_number,
        sort="creation-desc-name-desc",
    )
    cursor_position = (
        _decode_bound_cursor(cursor, "Order query", cursor_scope)
        if cursor
        else None
    )
    fields = [
        "name",
        "creation",
        "custom_ch_public_order_ref",
        "custom_ch_restaurant_status",
        "custom_ch_order_type",
        "grand_total",
        "currency",
    ]
    if cursor_position:
        cursor_creation, cursor_order_id = cursor_position
        before_cursor = frappe.get_list(
            "Sales Order",
            filters=filters + [["creation", "<", cursor_creation]],
            or_filters=None,
            fields=fields,
            order_by="creation desc, name desc",
            limit_page_length=page_size + 1,
        )
        same_creation = frappe.get_list(
            "Sales Order",
            filters=filters + [
                ["creation", "=", cursor_creation],
                ["name", "<", cursor_order_id],
            ],
            or_filters=None,
            fields=fields,
            order_by="creation desc, name desc",
            limit_page_length=page_size + 1,
        )
        rows = sorted(
            before_cursor + same_creation,
            key=lambda row: (row.creation, row.name),
            reverse=True,
        )[:page_size + 1]
    else:
        rows = frappe.get_list(
            "Sales Order",
            filters=filters,
            or_filters=None,
            fields=fields,
            order_by="creation desc, name desc",
            limit_page_length=page_size + 1,
        )
    has_more = len(rows) > page_size
    rows = rows[:page_size]
    orders = []
    for row in rows:
        order = frappe.get_doc("Sales Order", row.name)
        orders.append({
            "order_id": row.name,
            "public_order_number": row.custom_ch_public_order_ref,
            "display_order_number": _display_order_number(row.name),
            "status": row.custom_ch_restaurant_status,
            "order_type": row.custom_ch_order_type,
            "created_at": _to_utc_iso(row.creation),
            "total": row.grand_total,
            "currency": row.currency,
            "payment_state": _customer_payment_status(order),
            "items": [
                {
                    "item_code": item.item_code,
                    "item_name": item.item_name,
                    "quantity": item.qty,
                    "rate": item.rate,
                }
                for item in (order.get("items") or [])
            ],
        })
    next_cursor = (
        _encode_bound_cursor(rows[-1].creation, rows[-1].name, cursor_scope)
        if has_more and rows
        else None
    )
    return {"orders": orders, "next_cursor": next_cursor}


@frappe.whitelist(methods=["GET"])
def get_order_status_history(sales_order, actor_user, cursor=None, limit=20):
    _require_actor(actor_user, CASHIER_ROLES)
    page_size = _parse_page_size(limit, "Order status history")
    order = frappe.get_doc("Sales Order", str(sales_order))
    _check_order_read_permission(order)

    cursor_scope = _bound_cursor_scope(
        "order-status-history",
        sales_order=order.name,
        sort="creation-asc-name-asc",
    )
    cursor_position = (
        _decode_bound_cursor(cursor, "Order status history", cursor_scope)
        if cursor
        else None
    )
    filters = [
        ["reference_doctype", "=", "Sales Order"],
        ["reference_name", "=", order.name],
        ["comment_type", "=", "Info"],
        ["content", "like", '%"occurred_at_utc"%'],
    ]
    if cursor_position:
        cursor_creation, cursor_event_id = cursor_position
        after_cursor = frappe.get_list(
            "Comment",
            filters=filters + [["creation", ">", cursor_creation]],
            or_filters=None,
            fields=["name", "creation", "content"],
            order_by="creation asc, name asc",
            limit_page_length=page_size + 1,
        )
        same_creation = frappe.get_list(
            "Comment",
            filters=filters + [
                ["creation", "=", cursor_creation],
                ["name", ">", cursor_event_id],
            ],
            or_filters=None,
            fields=["name", "creation", "content"],
            order_by="creation asc, name asc",
            limit_page_length=page_size + 1,
        )
        comments = sorted(
            after_cursor + same_creation,
            key=lambda comment: (comment.creation, comment.name),
        )[:page_size + 1]
    else:
        comments = frappe.get_list(
            "Comment",
            filters=filters,
            or_filters=None,
            fields=["name", "creation", "content"],
            order_by="creation asc, name asc",
            limit_page_length=page_size + 1,
        )
    has_more = len(comments) > page_size
    page = comments[:page_size]
    events = []
    for comment in page:
        try:
            record = json.loads(comment.content)
        except (TypeError, ValueError, json.JSONDecodeError):
            continue
        if not isinstance(record, dict):
            continue
        event_name = record.get("event")
        if not isinstance(event_name, str) or event_name not in STATUS_HISTORY_EVENT_STATES:
            continue
        status = record.get("status")
        if not isinstance(status, str):
            status = STATUS_HISTORY_EVENT_STATES[event_name]
        occurred_at = record.get("occurred_at_utc")
        if status not in ORDER_QUERY_STATUSES or not isinstance(occurred_at, str):
            continue
        try:
            parsed_occurred_at = datetime.fromisoformat(
                occurred_at.replace("Z", "+00:00")
            )
        except ValueError:
            continue
        if parsed_occurred_at.tzinfo is None:
            continue
        events.append({
            "event_id": comment.name,
            "status": status,
            "occurred_at_utc": _to_utc_iso(parsed_occurred_at),
        })
    next_cursor = (
        _encode_bound_cursor(page[-1].creation, page[-1].name, cursor_scope)
        if has_more and page
        else None
    )
    return {"events": events, "next_cursor": next_cursor}


@frappe.whitelist(methods=["GET"])
def get_order(sales_order):
    order = frappe.get_doc("Sales Order", sales_order)
    _check_order_read_permission(order)
    return _serialize_order(order)


@frappe.whitelist(methods=["GET"])
def get_checklists(sales_order, actor_user):
    _require_actor(actor_user, KITCHEN_ROLES)
    order = frappe.get_doc("Sales Order", sales_order)
    if (
        order.set_warehouse != WAREHOUSE
        or order.docstatus != 1
        or order.custom_ch_restaurant_status not in ("Awaiting Kitchen", "Preparing", "Ready")
    ):
        frappe.throw(_("Kitchen checklists are unavailable for this order."), frappe.DoesNotExistError)
    tasks = frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": order.name},
        fields=[
            "name",
            "sales_order",
            "sales_order_item",
            "task_label",
            "is_required",
            "is_complete",
            "completed_by",
            "completed_at",
            "idx",
        ],
        order_by="idx asc, creation asc, name asc",
    )
    return [_serialize_checklist(task) for task in tasks]


@frappe.whitelist(methods=["GET"])
def get_kitchen_queue(actor_user, cursor=None, limit=20):
    _require_actor(actor_user, KITCHEN_ROLES)
    page_size = _parse_kitchen_page_size(limit)
    filters = {
        "docstatus": 1,
        "set_warehouse": WAREHOUSE,
        "custom_ch_public_order_ref": ["is", "set"],
        "custom_ch_restaurant_status": ["in", ["Awaiting Kitchen", "Preparing", "Ready"]],
    }
    or_filters = None
    if cursor:
        cursor_creation, cursor_order_id = _decode_kitchen_cursor(cursor)
        or_filters = [
            {"creation": [">", cursor_creation]},
            {"creation": cursor_creation, "name": [">", cursor_order_id]},
        ]

    rows = frappe.get_all(
        "Sales Order",
        filters=filters,
        or_filters=or_filters,
        fields=["name", "creation"],
        order_by="creation asc, name asc",
        limit_page_length=page_size + 1,
    )
    has_more = len(rows) > page_size
    rows = rows[:page_size]
    orders = [
        _serialize_kitchen_queue_order(frappe.get_doc("Sales Order", row.name))
        for row in rows
    ]
    next_cursor = (
        _encode_kitchen_cursor(rows[-1].creation, rows[-1].name)
        if has_more and rows
        else None
    )
    return {"orders": orders, "next_cursor": next_cursor}


@frappe.whitelist(methods=["GET"])
def get_public_status_snapshot():
    rows = frappe.db.sql(
        """
        SELECT
            name,
            custom_ch_public_order_ref,
            custom_ch_restaurant_status,
            custom_ch_public_status_version
        FROM `tabSales Order`
        WHERE docstatus = 1
            AND set_warehouse = %s
            AND custom_ch_public_order_ref IS NOT NULL
            AND custom_ch_public_order_ref != ''
            AND custom_ch_restaurant_status IN (
                'Awaiting Payment',
                'Awaiting Kitchen',
                'Preparing',
                'Ready'
            )
        ORDER BY creation ASC, name ASC
        """,
        (WAREHOUSE,),
        as_dict=True,
    )
    return {
        "generated_at": _to_utc_iso(datetime.now(timezone.utc)),
        "orders": [
            {
                "public_order_number": row.custom_ch_public_order_ref,
                "display_order_number": _display_order_number(row.name),
                "category": _public_status_category(row.custom_ch_restaurant_status),
                "version": int(row.custom_ch_public_status_version or 0),
            }
            for row in rows
            if _public_status_category(row.custom_ch_restaurant_status)
        ],
    }


@frappe.whitelist(methods=["GET"])
def get_receipt(sales_order, actor_user):
    _require_actor(actor_user, CASHIER_ROLES)
    order = frappe.get_doc("Sales Order", sales_order)
    _check_order_read_permission(order)
    if not order.custom_ch_sales_invoice:
        frappe.throw(_("A receipt is available after a Sales Invoice is submitted."))
    invoice = frappe.get_doc("Sales Invoice", order.custom_ch_sales_invoice)
    if invoice.docstatus != 1:
        frappe.throw(_("A submitted Sales Invoice is required for a receipt."))
    if flt(invoice.outstanding_amount, invoice.precision("outstanding_amount")) > 0:
        frappe.throw(_("A paid receipt requires a fully reconciled submitted Sales Invoice."))
    simulated = bool(order.custom_ch_demo_payment)
    if bool(getattr(invoice, "custom_ch_demo_payment", 0)) != simulated:
        frappe.throw(_("The Sales Invoice simulation marker does not match the Sales Order."), frappe.ValidationError)
    if not _invoice_has_reconciled_advance(invoice, order.name):
        frappe.throw(_("A verified advance allocation is required before issuing a paid receipt."))
    if not order.custom_ch_payment_attempt:
        frappe.throw(_("A verified Payment Attempt is required for a receipt."))
    attempt = frappe.get_doc("Payment Attempt", order.custom_ch_payment_attempt)
    if (
        attempt.sales_order != order.name
        or attempt.sales_invoice != invoice.name
        or not attempt.payment_entry
    ):
        frappe.throw(_("The receipt Payment Attempt does not match the submitted invoice."), frappe.ValidationError)
    receipt = {
        "sales_order": order.name,
        "public_order_number": order.custom_ch_public_order_ref,
        "sales_invoice": invoice.name,
        "issued_at_utc": _to_utc_iso(invoice.creation),
        "simulated": simulated,
        "simulation_label": SIMULATION_LABEL if simulated else None,
        "items": [
            {
                "item_code": item.item_code,
                "item_name": item.item_name,
                "quantity": item.qty,
                "unit_price": item.rate,
                "amount": item.amount,
            }
            for item in invoice.items
        ],
        "currency": invoice.currency,
        "net_total": invoice.net_total,
        "tax_total": invoice.total_taxes_and_charges,
        "total": invoice.grand_total,
        "payment_method": attempt.payment_method,
        "tenders": [{
            "method": attempt.payment_method,
            "amount": attempt.amount,
            "gross_total": attempt.get("gross_total") or attempt.amount,
            "discount_type": attempt.get("discount_type") or "NONE",
            "gross_total": attempt.get("gross_total") or attempt.amount,
            "discount_type": attempt.get("discount_type") or "NONE",
            "discount_id_number": attempt.get("discount_id_number") or "",
            "discount_id_verified": bool(attempt.get("discount_id_verified")),
            "vat_exempt_sales": attempt.get("vat_exempt_sales") or 0,
            "discount_amount": attempt.get("discount_amount") or 0,
            "net_amount_payable": attempt.get("net_amount_payable") or attempt.amount,
            "cash_tendered": attempt.cash_tendered,
            "change_due": attempt.change_due,
        }],
        "change_due": attempt.change_due,
    }
    return receipt


def expire_unpaid_orders():
    now_utc = _to_utc_iso(datetime.now(timezone.utc))
    candidates = frappe.get_all(
        "Sales Order",
        filters={
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "custom_ch_expires_at_utc": ["<=", now_utc],
        },
        fields=["name"],
        order_by="custom_ch_expires_at_utc asc",
        limit_page_length=200,
    )
    for candidate in candidates:
        savepoint = f"ch_expiry_{hashlib.sha256(candidate.name.encode('utf-8')).hexdigest()[:16]}"
        frappe.db.savepoint(savepoint)
        try:
            order = _lock_sales_order(candidate.name)
            if order.docstatus == 1 and order.custom_ch_restaurant_status == "Awaiting Payment":
                if _has_unresolved_payment_attempt(order.name):
                    _record_event(
                        order,
                        "expiry_blocked_payment_unknown",
                        "Automatic expiry was blocked because a payment operation is unresolved.",
                    )
                    continue
                if _is_expired(order):
                    _expire_order(order)
        except Exception:
            # Scheduler jobs catch per-order errors and otherwise the worker would
            # commit any earlier reservation/status writes from this candidate.
            frappe.db.rollback(save_point=savepoint)
            frappe.log_error(
                title=f"Crispy Haven expiry failed for {candidate.name}",
                message=frappe.get_traceback(),
            )
            raise


def _validate_requested_items(items):
    if isinstance(items, dict):
        items = [items]
    if not isinstance(items, list) or not items or len(items) > 50:
        frappe.throw(_("An order must contain between 1 and 50 item lines."))
    seen = set()
    stock_by_item = {}
    for row in items:
        if not isinstance(row, dict):
            frappe.throw(_("Every order line must be an object."))
        item_code = str(row.get("item_code") or "").strip()
        qty = flt(row.get("qty"))
        if not item_code or not math.isfinite(qty) or qty <= 0 or qty > 99:
            frappe.throw(_("Each order line requires a valid item and quantity."))
        if item_code in seen:
            frappe.throw(_("Combine duplicate items into one order line."))
        seen.add(item_code)
        item = frappe.db.get_value(
            "Item", item_code, ["disabled", "is_sales_item", "is_stock_item"], as_dict=True
        )
        if not item or item.disabled or not item.is_sales_item:
            frappe.throw(_("Item {0} is not available for sale.").format(item_code))
        stock_by_item[item_code] = bool(int(item.is_stock_item or 0))
    return stock_by_item


def _order_request_matches(order, items, order_type, table_number=None):
    if order.get("custom_ch_order_type") != order_type:
        return False
    if str(order.get("custom_ch_table_number") or "") != str(table_number or ""):
        return False
    requested = sorted(
        (str(row.get("item_code") or "").strip(), flt(row.get("qty")))
        for row in items
    )
    existing = sorted(
        (str(row.item_code), flt(row.qty))
        for row in (order.get("items") or [])
    )
    return requested == existing


def _lock_sales_order(name):
    if not name:
        frappe.throw(_("Sales Order is required."))
    rows = frappe.db.sql(
        "SELECT name FROM `tabSales Order` WHERE name = %s FOR UPDATE",
        str(name),
    )
    if not rows:
        frappe.throw(_("Sales Order {0} does not exist.").format(name))
    return frappe.get_doc("Sales Order", str(name), for_update=True)


def _require_actor(actor_user, allowed_roles):
    actor_user = str(actor_user or "").strip()
    if frappe.session.user != actor_user:
        frappe.throw(
            _("The acting identity must match the authenticated Frappe session."),
            frappe.PermissionError,
        )
    if not actor_user or not frappe.db.exists("User", actor_user):
        frappe.throw(_("A valid acting user is required."), frappe.PermissionError)
    user = frappe.get_doc("User", actor_user)
    if user.enabled != 1:
        frappe.throw(_("The acting user is disabled."), frappe.PermissionError)
    if not allowed_roles.intersection(frappe.get_roles(actor_user)):
        frappe.throw(_("The acting user is not authorized for this operation."), frappe.PermissionError)
    return actor_user


def _check_order_read_permission(order):
    order.check_permission("read")
    if order.company != COMPANY or order.set_warehouse != WAREHOUSE:
        frappe.throw(
            _("This Sales Order is outside the configured company and warehouse."),
            frappe.PermissionError,
        )



def _payment_entry_sales_order_allocation(payment_entry, sales_order):
    rows = frappe.get_all(
        "Payment Entry Reference",
        filters={
            "parent": payment_entry,
            "reference_doctype": "Sales Order",
            "reference_name": sales_order,
        },
        fields=["allocated_amount"],
        limit_page_length=20,
    )
    return sum(flt(row.allocated_amount) for row in rows)

def _assert_cancellation_has_no_submitted_advance(order):
    if _sales_order_advance_amount(order.name) > 0:
        frappe.throw(
            _("An order with a submitted advance requires manual payment reconciliation before cancellation."),
            frappe.ValidationError,
        )


def _sales_order_advance_amount(sales_order):
    row = frappe.db.sql(
        """
        SELECT COALESCE(SUM(per.allocated_amount), 0)
        FROM `tabPayment Entry Reference` per
        INNER JOIN `tabPayment Entry` pe ON pe.name = per.parent
        WHERE pe.docstatus = 1
            AND pe.payment_type = 'Receive'
            AND pe.party_type = 'Customer'
            AND per.reference_doctype = 'Sales Order'
            AND per.reference_name = %s
        """,
        sales_order,
    )
    return flt(row[0][0]) if row else 0


def _invoice_has_reconciled_advance(invoice, sales_order):
    if invoice.docstatus != 1:
        return False
    required_amount = flt(invoice.grand_total)
    order = frappe.db.get_value(
        "Sales Order",
        sales_order,
        [
            "custom_ch_payment_attempt",
            "custom_ch_demo_payment",
            "customer",
            "company",
        ],
        as_dict=True,
    )
    if (
        not order
        or not order.custom_ch_payment_attempt
        or order.customer != invoice.customer
        or order.company != invoice.company
    ):
        return False

    attempt = frappe.db.get_value(
        "Payment Attempt",
        order.custom_ch_payment_attempt,
        [
            "sales_order",
            "payment_entry",
            "payment_method",
            "status",
            "is_simulated",
            "amount",
            "currency",
            "accounting_operation_id",
            "accounting_retry_count",
        ],
        as_dict=True,
    )
    simulated = bool(order.custom_ch_demo_payment)
    if (
        not attempt
        or attempt.sales_order != sales_order
        or bool(attempt.is_simulated) != simulated
        or attempt.status != ("Simulated" if simulated else "Confirmed")
        or not attempt.payment_entry
        or attempt.currency != invoice.currency
        or flt(attempt.amount) < required_amount
    ):
        return False

    allocated_amount = sum(
        flt(advance.allocated_amount)
        for advance in invoice.advances
        if advance.reference_type == "Payment Entry"
        and advance.reference_name == attempt.payment_entry
    )
    if allocated_amount < required_amount:
        return False

    payment_entry = frappe.db.get_value(
        "Payment Entry",
        attempt.payment_entry,
        [
            "docstatus",
            "payment_type",
            "party_type",
            "party",
            "company",
            "mode_of_payment",
            "paid_to",
            "custom_ch_payment_attempt",
            "custom_ch_payment_operation_key",
            "custom_ch_demo_payment",
        ],
        as_dict=True,
    )
    if (
        not payment_entry
        or payment_entry.docstatus != 1
        or payment_entry.payment_type != "Receive"
        or payment_entry.party_type != "Customer"
        or payment_entry.party != invoice.customer
        or payment_entry.company != invoice.company
        or payment_entry.mode_of_payment != attempt.payment_method
        or bool(payment_entry.custom_ch_demo_payment) != simulated
        or payment_entry.custom_ch_payment_attempt != order.custom_ch_payment_attempt
        or payment_entry.custom_ch_payment_operation_key
        != f"{attempt.accounting_operation_id}:{int(attempt.accounting_retry_count or 0)}"
    ):
        return False

    if simulated and payment_entry.paid_to != _get_demo_payment_account(attempt.payment_method):
        return False

    return True


def _assert_full_reservation(order):
    reservations = frappe.get_all(
        "Stock Reservation Entry",
        filters={
            "voucher_type": "Sales Order",
            "voucher_no": order.name,
            "docstatus": 1,
        },
        fields=["voucher_detail_no", "warehouse", "reserved_qty"],
    )
    by_item = {}
    for row in reservations:
        if row.warehouse != WAREHOUSE:
            frappe.throw(_("ERPNext reserved stock outside the operational warehouse."))
        by_item[row.voucher_detail_no] = by_item.get(row.voucher_detail_no, 0) + flt(row.reserved_qty)

    for item in order.items:
        if item.is_stock_item and by_item.get(item.name, 0) < flt(item.stock_qty):
            frappe.throw(
                _("ERPNext could not reserve the full quantity for item {0}.").format(item.item_code)
            )
    return reservations


def _cancel_order_stock_reservations(order, reservation_rows):
    for row in reservation_rows:
        reservation_name = row.get("name")
        if not reservation_name:
            frappe.throw(_("ERPNext returned an unnamed Stock Reservation Entry."))
        reservation = frappe.get_doc("Stock Reservation Entry", reservation_name)
        previous_ignore_permissions = reservation.flags.ignore_permissions
        reservation.flags.ignore_permissions = True
        try:
            reservation.cancel()
        finally:
            reservation.flags.ignore_permissions = previous_ignore_permissions
    previous_ignore_permissions = order.flags.ignore_permissions
    order.flags.ignore_permissions = True
    try:
        order.update_reserved_qty()
    finally:
        order.flags.ignore_permissions = previous_ignore_permissions


def _cancel_active_order_stock_reservations(order):
    """Release only this Sales Order's active reservations through the internal boundary."""
    reservations = frappe.get_all(
        "Stock Reservation Entry",
        filters={
            "voucher_type": "Sales Order",
            "voucher_no": order.name,
            "docstatus": 1,
        },
        fields=["name"],
    )
    if reservations:
        _cancel_order_stock_reservations(order, reservations)
    return len(reservations)


def _prepare_sales_invoice(sales_order, demo_order, sales_order_doc=None):
    invoice = make_sales_invoice(sales_order, ignore_permissions=True)
    invoice.custom_ch_sales_invoice_operation_key = f"{sales_order}:sales-invoice"
    invoice.custom_ch_demo_payment = 1 if demo_order else 0
    invoice.update_stock = 0
    invoice.allocate_advances_automatically = 1
    if sales_order_doc:
        attempt_name = sales_order_doc.get("custom_ch_payment_attempt")
        if attempt_name:
            attempt = frappe.get_doc("Payment Attempt", attempt_name)
            if attempt.discount_type in ("SENIOR", "PWD"):
                _apply_senior_pwd_discount(invoice, sales_order_doc, attempt)
    invoice.set_advances()
    if demo_order:
        invoice.remarks = SIMULATION_LABEL
    return invoice


def _apply_senior_pwd_discount(invoice, order, attempt):
    totals = _calculate_payment_totals(
        order,
        attempt.discount_type,
        attempt.discount_id_number,
    )
    precision = invoice.precision("grand_total")
    source_items = {item.name: item for item in order.items}
    invoice_items = list(invoice.items)
    if not invoice_items or len(invoice_items) != len(source_items):
        frappe.throw(_("The Sales Invoice items do not match the discounted Sales Order."), frappe.ValidationError)

    base_amounts = []
    for row in invoice_items:
        source = source_items.get(row.get("so_detail"))
        if not source or flt(row.qty) != flt(source.qty):
            frappe.throw(_("The Sales Invoice items do not match the discounted Sales Order."), frappe.ValidationError)
        base_amounts.append(flt(flt(source.amount, precision) / (1 + VAT_RATE), precision))

    rounding_adjustment = flt(totals["vat_exempt_sales"] - sum(base_amounts), precision)
    base_amounts[-1] = flt(base_amounts[-1] + rounding_adjustment, precision)
    for row, amount in zip(invoice_items, base_amounts):
        if flt(row.qty) <= 0:
            frappe.throw(_("The discounted Sales Invoice contains an invalid quantity."), frappe.ValidationError)
        row.rate = flt(amount / flt(row.qty), 6)

    invoice.set("taxes", [])
    invoice.taxes_and_charges = None
    invoice.apply_discount_on = "Net Total"
    invoice.additional_discount_percentage = 100 * SENIOR_PWD_DISCOUNT_RATE
    invoice.custom_ch_discount_type = attempt.discount_type
    invoice.custom_ch_discount_id_number = attempt.discount_id_number
    invoice.custom_ch_discount_id_verified = attempt.discount_id_verified
    invoice.custom_ch_discount_verified_by = attempt.discount_verified_by
    invoice.custom_ch_discount_verified_at = attempt.discount_verified_at
    invoice.custom_ch_gross_total = totals["gross_total"]
    invoice.custom_ch_vat_exempt_sales = totals["vat_exempt_sales"]
    invoice.custom_ch_discount_amount = totals["discount_amount"]
    invoice.custom_ch_net_amount_payable = totals["net_amount_payable"]
    invoice.calculate_taxes_and_totals()

    if (
        flt(invoice.net_total, precision) != totals["vat_exempt_sales"]
        or flt(invoice.discount_amount, precision) != totals["discount_amount"]
        or flt(invoice.grand_total, precision) != totals["net_amount_payable"]
    ):
        frappe.throw(
            _("ERPNext could not calculate the approved VAT-exempt Senior/PWD invoice totals."),
            frappe.ValidationError,
        )


def _refresh_order_reserved_quantities(order, previous_stock_bins):
    from erpnext.stock.stock_balance import get_reserved_qty, update_bin_qty

    order.update_reserved_qty()
    current_stock_bins = {
        (row.item_code, row.warehouse)
        for row in order.items
        if row.is_stock_item and row.warehouse
    }
    for item_code, warehouse in previous_stock_bins - current_stock_bins:
        update_bin_qty(
            item_code,
            warehouse,
            {"reserved_qty": get_reserved_qty(item_code, warehouse)},
        )


def _create_checklists(order):
    for item in order.items:
        frappe.get_doc(
            {
                "doctype": "Kitchen Checklist Item",
                "sales_order": order.name,
                "sales_order_item": item.name,
                "task_label": "Preparation complete",
                "is_required": 1,
                "is_complete": 0,
            }
        ).insert(ignore_permissions=True)


def _replace_uncompleted_checklists(order):
    checklists = frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": order.name},
        fields=["name", "is_complete"],
    )
    if any(row.is_complete for row in checklists):
        frappe.throw(_("Completed checklist state cannot be replaced."))
    for row in checklists:
        frappe.delete_doc("Kitchen Checklist Item", row.name, ignore_permissions=True, force=True)
    _create_checklists(order)


def _validate_checklists_complete(order):
    checklists = frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": order.name, "is_required": 1},
        fields=["sales_order_item", "is_complete"],
    )
    by_item = {}
    for task in checklists:
        by_item.setdefault(task.sales_order_item, []).append(task)
    for item in order.items:
        tasks = by_item.get(item.name, [])
        if not tasks or any(not task.is_complete for task in tasks):
            frappe.throw(
                _(CHECKLIST_INCOMPLETE_MESSAGE),
                title=_("Checklist Incomplete"),
            )



def _payment_request_fingerprint(
    sales_order,
    payment_method,
    amount,
    currency,
    cash_tendered,
    reference_no,
    cash_received_confirmed,
    actor_user,
    discount_type="NONE",
    discount_id_number="",
    discount_id_verified=False,
):
    discount_id_hash = (
        hashlib.sha256(str(discount_id_number or "").strip().encode("utf-8")).hexdigest()
        if discount_id_number
        else ""
    )
    canonical = json.dumps(
        {
            "sales_order": str(sales_order),
            "payment_method": str(payment_method),
            "amount": str(flt(amount, 6)),
            "currency": str(currency),
            "cash_tendered": str(flt(cash_tendered, 6)),
            "reference_no": str(reference_no or ""),
            "cash_received_confirmed": bool(cash_received_confirmed),
            "actor_user": str(actor_user),
            "discount_type": str(discount_type or "NONE"),
            "discount_id_hash": discount_id_hash,
            "discount_id_verified": bool(discount_id_verified),
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _calculate_payment_totals(order, discount_type="NONE", discount_id_number=""):
    discount_type = str(discount_type or "NONE").strip().upper()
    discount_id_number = str(discount_id_number or "").strip()
    if discount_type not in DISCOUNT_TYPES:
        frappe.throw(_("Unsupported discount type."), frappe.ValidationError)
    if discount_type == "NONE":
        if discount_id_number:
            frappe.throw(_("A discount ID cannot be supplied without a discount type."), frappe.ValidationError)
        gross_total = flt(order.grand_total, order.precision("grand_total"))
        return {
            "gross_total": gross_total,
            "vat_exempt_sales": 0,
            "discount_amount": 0,
            "net_amount_payable": gross_total,
            "discount_type": "NONE",
            "discount_id_number": "",
        }

    if not _is_isolated_demo_environment():
        frappe.throw(_("Senior/PWD discounts are enabled only in an isolated test environment."), frappe.PermissionError)
    if not DISCOUNT_ID_RE.fullmatch(discount_id_number):
        frappe.throw(_("A valid Senior Citizen or PWD ID is required."), frappe.ValidationError)
    if (
        getattr(order, "taxes_and_charges", None)
        or getattr(order, "taxes", None)
        or any(getattr(item, "item_tax_template", None) for item in order.items)
    ):
        frappe.throw(
            _("This discount flow requires VAT-inclusive menu prices without existing Sales Order tax rows."),
            frappe.ValidationError,
        )

    precision = order.precision("grand_total")
    gross_total = flt(order.grand_total, precision)
    item_total = flt(sum(flt(item.amount, precision) for item in order.items), precision)
    if gross_total <= 0 or item_total != gross_total:
        frappe.throw(
            _("The order total does not match its VAT-inclusive item amounts."),
            frappe.ValidationError,
        )
    vat_exempt_sales = flt(gross_total / (1 + VAT_RATE), precision)
    discount_amount = flt(vat_exempt_sales * SENIOR_PWD_DISCOUNT_RATE, precision)
    net_amount_payable = flt(vat_exempt_sales - discount_amount, precision)
    if net_amount_payable <= 0:
        frappe.throw(_("The discounted payment amount must be greater than zero."), frappe.ValidationError)
    return {
        "gross_total": gross_total,
        "vat_exempt_sales": vat_exempt_sales,
        "discount_amount": discount_amount,
        "net_amount_payable": net_amount_payable,
        "discount_type": discount_type,
        "discount_id_number": discount_id_number,
    }


def _find_payment_entry_for_operation(operation_key):
    rows = frappe.get_all(
        "Payment Entry",
        filters={"custom_ch_payment_operation_key": operation_key},
        fields=["name", "docstatus"],
        limit_page_length=2,
    )
    if len(rows) > 1:
        frappe.throw(
            _("Multiple Payment Entries share one payment operation identity; manual reconciliation is required."),
            frappe.ValidationError,
        )
    return frappe.get_doc("Payment Entry", rows[0].name) if rows else None


def _refund_request_fingerprint(order, invoice, attempt, reason, actor_user, confirmed):
        canonical = json.dumps(
            {
                "sales_order": order.name,
                "sales_invoice": invoice.name,
                "amount": str(flt(invoice.grand_total, invoice.precision("grand_total"))),
                "currency": invoice.currency,
                "payment_attempt": attempt.name,
                "reason": reason,
                "actor_user": actor_user,
                "confirmed": str(confirmed).lower() in ("1", "true"),
            },
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _find_sales_return_for_operation(operation_key):
        rows = frappe.get_all(
            "Sales Invoice",
            filters={"custom_ch_refund_operation_key": operation_key},
            fields=["name", "docstatus"],
            limit_page_length=2,
        )
        if len(rows) > 1:
            frappe.throw(_("Multiple refund credit notes share one refund operation identity."))
        return frappe.get_doc("Sales Invoice", rows[0]["name"]) if rows else None


def _verify_full_refund_invoice(credit_note, invoice):
        if credit_note.docstatus != 1 or not credit_note.is_return:
            return "The refund Sales Invoice is not a submitted return."
        if credit_note.return_against != invoice.name:
            return "The refund does not reference the original Sales Invoice."
        if credit_note.company != invoice.company or credit_note.customer != invoice.customer:
            return "The refund customer or company does not match the original invoice."
        if credit_note.update_stock != 0:
            return "The refund must not create stock movements."
        if flt(credit_note.grand_total, invoice.precision("grand_total")) != -flt(
            invoice.grand_total, invoice.precision("grand_total")
        ):
            return "The credit note is not a full refund of the original invoice."

        original_items = {}
        for row in invoice.items:
            values = original_items.setdefault(row.item_code, [0.0, 0.0])
            values[0] += flt(row.qty)
            values[1] += flt(row.amount)
        returned_items = {}
        for row in credit_note.items:
            values = returned_items.setdefault(row.item_code, [0.0, 0.0])
            values[0] += flt(row.qty)
            values[1] += flt(row.amount)
        if original_items.keys() != returned_items.keys():
            return "The returned item codes do not match the original invoice."
        for item_code, values in original_items.items():
            returned = returned_items[item_code]
            if flt(values[0] + returned[0], 6) or flt(values[1] + returned[1], 6):
                return "The credit note does not return the full original item quantities and amounts."
        return None


def _verify_refund_payment_entry(payment_entry, credit_note, order, attempt, refund_account):
        if payment_entry.docstatus != 1:
            return "The refund Payment Entry is not submitted."
        if (
            payment_entry.payment_type != "Pay"
            or payment_entry.party_type != "Customer"
            or payment_entry.party != order.customer
            or payment_entry.company != order.company
        ):
            return "The refund Payment Entry party, type, or company does not match the order."
        if payment_entry.mode_of_payment != attempt.payment_method:
            return "The refund Payment Entry method does not match the original payment."
        if (
            payment_entry.custom_ch_payment_operation_key
            != f"refund:{credit_note.custom_ch_refund_operation_key}:payment"
            or payment_entry.custom_ch_payment_attempt != attempt.name
            or bool(payment_entry.custom_ch_demo_payment) != bool(attempt.is_simulated)
        ):
            return "The refund Payment Entry operation identity or simulation marker conflicts."
        if payment_entry.paid_from != refund_account or payment_entry.paid_to != credit_note.debit_to:
            return "The refund Payment Entry accounts do not match the configured payment method and credit note."
        expected_amount = abs(flt(credit_note.grand_total))
        if (
            flt(payment_entry.paid_amount, 6) != expected_amount
            or flt(payment_entry.received_amount, 6) != expected_amount
        ):
            return "The refund Payment Entry does not cover the full credit-note amount."
        allocated_amount = sum(
            abs(flt(reference.allocated_amount))
            for reference in payment_entry.references
            if reference.reference_doctype == "Sales Invoice"
            and reference.reference_name == credit_note.name
        )
        if flt(allocated_amount, 6) < expected_amount:
            return "The refund Payment Entry is not fully allocated to the credit note."
        return None


def _finalize_payment_entry(attempt, order, payment_entry, actor_user):
    _assert_payment_reconciliation_state(attempt, order)
    already_confirmed = attempt.status == "Confirmed"
    amount = flt(attempt.amount)
    expected_account = _get_payment_account(attempt.payment_method)
    failure_reason = None

    if (
        payment_entry.docstatus != 1
        or payment_entry.payment_type != "Receive"
        or payment_entry.party_type != "Customer"
        or payment_entry.party != order.customer
        or payment_entry.company != order.company
        or payment_entry.mode_of_payment != attempt.payment_method
        or payment_entry.paid_to != expected_account
        or bool(payment_entry.get("custom_ch_demo_payment"))
        or payment_entry.custom_ch_payment_attempt != attempt.name
        or payment_entry.custom_ch_payment_operation_key
        != f"{attempt.accounting_operation_id}:{int(attempt.accounting_retry_count or 0)}"
        or flt(payment_entry.paid_amount, 6) != flt(amount, 6)
        or flt(payment_entry.received_amount, 6) != flt(amount, 6)
    ):
        failure_reason = "Payment Entry identity, payment method, destination account, demo flag, or received amount conflicts."
    else:
        allocated_amount = _payment_entry_sales_order_allocation(payment_entry.name, order.name)
        if flt(allocated_amount, 6) != flt(amount, 6):
            failure_reason = "Submitted Payment Entry does not establish the exact required Sales Order advance."

    if failure_reason:
        attempt.status = "Outcome Unknown"
        attempt.failure_reason = failure_reason
        attempt.payment_entry = payment_entry.name
        attempt.save(ignore_permissions=True)
        _record_event(
            order,
            "payment_reconciliation_rejected",
            {
                "attempt": attempt.name,
                "payment_entry": payment_entry.name,
                "result": failure_reason,
            },
            actor_user,
        )
        frappe.db.commit()
        frappe.throw(
            _("Payment outcome conflicts with the original operation; manual reconciliation is required."),
            frappe.ValidationError,
        )

    # A replay of an already-confirmed payment must never move a kitchen-rejected,
    # voided, expired, or otherwise progressed order backwards.
    if already_confirmed and order.custom_ch_restaurant_status in {"Preparing", "Ready", "Completed"}:
        return _serialize_payment_attempt(attempt)

    attempt.status = "Confirmed"
    attempt.payment_entry = payment_entry.name
    attempt.failure_reason = None
    attempt.resolved_at = attempt.resolved_at or _utc_now_naive()
    attempt.save(ignore_permissions=True)
    order.db_set(
        {
            "custom_ch_restaurant_status": "Awaiting Kitchen",
            "custom_ch_payment_attempt": attempt.name,
            "custom_ch_demo_payment": 0,
        },
        update_modified=False,
    )
    if not already_confirmed:
        _record_event(
            order,
            "payment_advance_confirmed",
            f"ERPNext Payment Entry {payment_entry.name} was verified as the submitted Cash advance. Customer-facing PAID remains unavailable until Sales Invoice allocation is verified.",
            actor_user,
            idempotency_key=attempt.idempotency_key,
        )
    return _serialize_payment_attempt(attempt)


def _finalize_simulated_payment_entry(attempt, order, payment_entry, account, actor_user):
    amount = flt(attempt.amount)
    if (
        payment_entry.docstatus != 1
        or payment_entry.payment_type != "Receive"
        or payment_entry.party_type != "Customer"
        or payment_entry.party != order.customer
        or payment_entry.company != order.company
        or payment_entry.mode_of_payment != attempt.payment_method
        or payment_entry.paid_to != account
        or not payment_entry.get("custom_ch_demo_payment")
        or payment_entry.custom_ch_payment_attempt != attempt.name
        or payment_entry.custom_ch_payment_operation_key
        != f"{attempt.accounting_operation_id}:{int(attempt.accounting_retry_count or 0)}"
    ):
        failure_reason = "Simulated Payment Entry identity or demo-accounting attributes conflict."
    elif _payment_entry_sales_order_allocation(payment_entry.name, order.name) < amount:
        failure_reason = "Simulated Payment Entry does not establish the required Sales Order advance."
    else:
        failure_reason = None

    if failure_reason:
        attempt.status = "Outcome Unknown"
        attempt.failure_reason = failure_reason
        attempt.payment_entry = payment_entry.name
        attempt.save(ignore_permissions=True)
        frappe.db.commit()
        frappe.throw(
            _("Simulated payment outcome requires reconciliation: {0}").format(failure_reason),
            frappe.ValidationError,
        )

    attempt.status = "Simulated"
    attempt.payment_entry = payment_entry.name
    attempt.failure_reason = None
    attempt.resolved_at = _utc_now_naive()
    attempt.save(ignore_permissions=True)
    order.db_set(
        {
            "custom_ch_restaurant_status": "Awaiting Kitchen",
            "custom_ch_payment_attempt": attempt.name,
            "custom_ch_demo_payment": 1,
        },
        update_modified=False,
    )
    _record_event(
        order,
        "simulated_payment_resolved",
        f"Payment Entry {payment_entry.name} is marked {SIMULATION_LABEL}; it is not provider settlement.",
        actor_user,
        idempotency_key=attempt.idempotency_key,
    )
    return _serialize_demo_attempt(attempt)


def _reconcile_confirmed_payment_attempt(attempt, order):
    attempt = frappe.get_doc("Payment Attempt", attempt.name, for_update=True)
    operation_key = f"{attempt.accounting_operation_id}:{int(attempt.accounting_retry_count or 0)}"
    payment_entry = _find_payment_entry_for_operation(operation_key)
    if not payment_entry or payment_entry.name != attempt.payment_entry:
        attempt.status = "Outcome Unknown"
        attempt.failure_reason = "Previously confirmed Payment Entry could not be re-established by its durable operation identity."
        attempt.save(ignore_permissions=True)
        frappe.db.commit()
        frappe.throw(_("Payment records conflict; manual reconciliation is required."))
    return _finalize_payment_entry(attempt, order, payment_entry, attempt.actor_user)


def _reconcile_pending_payment_attempt(attempt, order):
    attempt = frappe.get_doc("Payment Attempt", attempt.name, for_update=True)
    operation_key = f"{attempt.accounting_operation_id}:{int(attempt.accounting_retry_count or 0)}"
    payment_entry = _find_payment_entry_for_operation(operation_key)
    if payment_entry:
        return _finalize_payment_entry(attempt, order, payment_entry, attempt.actor_user)

    attempt.status = "Outcome Unknown"
    attempt.failure_reason = (
        "The durable operation exists but no matching submitted Payment Entry can be established. "
        "Automatic retry is blocked pending authoritative reconciliation."
    )
    attempt.save(ignore_permissions=True)
    _record_event(
        order,
        "payment_outcome_unknown",
        f"Payment Attempt {attempt.name} could not be reconciled by operation identity; manual reconciliation is required.",
        attempt.actor_user,
    )
    frappe.db.commit()
    frappe.throw(_("Payment outcome is UNKNOWN. Do not retry; manual reconciliation is required."))


def _has_unresolved_payment_attempt(sales_order):
    return bool(
        frappe.get_all(
            "Payment Attempt",
            filters={
                "sales_order": sales_order,
                "status": ["in", ["Initiated", "Pending", "Outcome Unknown", "Retry Exhausted"]],
                "is_simulated": 0,
            },
            fields=["name"],
            limit_page_length=1,
        )
    )


def _has_active_demo_payment_attempt(sales_order):
    return bool(
        frappe.get_all(
            "Payment Attempt",
            filters={
                "sales_order": sales_order,
                "status": "Pending",
                "is_simulated": 1,
            },
            fields=["name"],
            limit_page_length=1,
        )
    )


def _customer_payment_status(order):
    attempt_name = order.get("custom_ch_payment_attempt")
    if not attempt_name:
        return "PENDING"
    attempt = frappe.db.get_value(
        "Payment Attempt",
        attempt_name,
        ["name", "status", "is_simulated", "payment_method"],
        as_dict=True,
    )
    if not attempt:
        return "UNKNOWN"
    if attempt.status in ("Outcome Unknown", "Retry Exhausted"):
        return "UNKNOWN"
    if attempt.status not in ("Confirmed", "Simulated"):
        return "PENDING"

    invoice_name = order.get("custom_ch_sales_invoice")
    if not invoice_name:
        return "SIMULATED" if attempt.status == "Simulated" else "ADVANCE_CONFIRMED"
    invoice = frappe.get_doc("Sales Invoice", invoice_name)
    if invoice.docstatus == 1 and _invoice_has_reconciled_advance(invoice, order.name):
        if flt(invoice.outstanding_amount, invoice.precision("outstanding_amount")) <= 0:
            refund_status = _completed_refund_payment_status(order, invoice, attempt)
            if refund_status:
                return refund_status
            return "SIMULATED" if attempt.status == "Simulated" else "PAID"
    return "ADVANCE_CONFIRMED"


def _completed_refund_payment_status(order, invoice, attempt):
    rows = frappe.get_all(
        "Sales Invoice",
        filters={"return_against": invoice.name, "is_return": 1},
        fields=["name", "docstatus", "custom_ch_refund_operation_key"],
        limit_page_length=2,
    )
    if not rows:
        return None
    if len(rows) > 1:
        frappe.throw(_("Multiple return invoices reference the same Crispy Haven sale."))
    if rows[0].docstatus != 1 or not rows[0].custom_ch_refund_operation_key:
        return "UNKNOWN"

    credit_note = frappe.get_doc("Sales Invoice", rows[0].name)
    if _verify_full_refund_invoice(credit_note, invoice):
        return "UNKNOWN"
    payment_operation_key = f"refund:{credit_note.custom_ch_refund_operation_key}:payment"
    payment_entry = _find_payment_entry_for_operation(payment_operation_key)
    if not payment_entry:
        return "UNKNOWN"
    refund_account = (
        _get_demo_payment_account(attempt.payment_method)
        if attempt.is_simulated
        else _get_payment_account(attempt.payment_method)
    )
    if (
        _verify_refund_payment_entry(payment_entry, credit_note, order, attempt, refund_account)
        or flt(credit_note.outstanding_amount, credit_note.precision("outstanding_amount")) != 0
    ):
        return "UNKNOWN"
    return "REFUNDED"

def _make_payment_attempt(
    order,
    method,
    idempotency_key,
    actor_user,
    status,
    is_simulated,
    amount=None,
    cash_tendered=0,
    change_due=0,
    payment_entry=None,
    request_fingerprint=None,
    accounting_retry_count=0,
    cash_received_confirmed=False,
    gross_total=None,
    discount_type="NONE",
    discount_id_number="",
    discount_id_verified=False,
    discount_verified_by=None,
    discount_verified_at=None,
    vat_exempt_sales=0,
    discount_amount=0,
    net_amount_payable=None,
):
    attempt = frappe.get_doc(
        {
            "doctype": "Payment Attempt",
            "sales_order": order.name,
            "payment_method": method,
            "status": status,
            "is_simulated": is_simulated,
            "actor_user": actor_user,
            "amount": amount if amount is not None else order.grand_total,
            "gross_total": gross_total if gross_total is not None else order.grand_total,
            "discount_type": discount_type,
            "discount_id_number": discount_id_number,
            "discount_id_verified": 1 if discount_id_verified else 0,
            "discount_verified_by": discount_verified_by if discount_id_verified else None,
            "discount_verified_at": discount_verified_at if discount_id_verified else None,
            "vat_exempt_sales": vat_exempt_sales,
            "discount_amount": discount_amount,
            "net_amount_payable": net_amount_payable if net_amount_payable is not None else amount or order.grand_total,
            "cash_tendered": cash_tendered,
            "change_due": change_due,
            "currency": order.currency,
            "idempotency_key": idempotency_key,
            "request_fingerprint": request_fingerprint,
            "accounting_retry_count": accounting_retry_count,
            "collection_retry_count": 0,
            "collection_operation_id": hashlib.sha256(f"{order.name}|collection|{idempotency_key}".encode("utf-8")).hexdigest(),
            "accounting_operation_id": hashlib.sha256(f"{order.name}|advance|{idempotency_key}".encode("utf-8")).hexdigest(),
            "cash_received_confirmed": 1 if cash_received_confirmed else 0,
            "payment_entry": payment_entry,
            "resolved_at": _utc_now_naive() if status in ("Confirmed", "Simulated", "Failed") else None,
        }
    )
    attempt.insert(ignore_permissions=True)
    return attempt


def _expire_order(order):
    _expire_pending_demo_attempts(order)
    if _has_unresolved_payment_attempt(order.name):
        frappe.throw(_("An order with an unresolved payment operation cannot expire or release its reservation."))
    _cancel_active_order_stock_reservations(order)
    order.db_set("custom_ch_restaurant_status", "Expired", update_modified=False)
    order.flags.ch_cancellation_reason = "unpaid_expiry"
    order.flags.ignore_permissions = True
    order.cancel()
    _record_event(order, "expired", "Unpaid order expired 10 minutes after Sales Order submission.")


def _is_expired(order, now=None):
    expiry = order.get("custom_ch_expires_at_utc")
    if not expiry:
        return False
    try:
        expires_at = datetime.fromisoformat(str(expiry).replace("Z", "+00:00"))
    except ValueError:
        frappe.throw(_("The order expiry timestamp is invalid."))
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    now = now or datetime.now(timezone.utc)
    return now.astimezone(timezone.utc) >= expires_at.astimezone(timezone.utc)


def _is_isolated_demo_environment():
    return (
        frappe.conf.get("crispy_haven_demo_mode") is True
        and frappe.conf.get("crispy_haven_demo_environment") == "isolated"
    )


def _to_utc_iso(value):
    return _as_utc(value).isoformat(timespec="seconds").replace("+00:00", "Z")


def _display_order_number(order_id):
    match = re.search(r"-(\d+)$", str(order_id or ""))
    return match.group(1) if match else None


def _utc_now_naive():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _to_utc_naive(value):
    return _as_utc(value).replace(tzinfo=None)


def _as_utc(value):
    if not isinstance(value, datetime):
        raise TypeError("Expected a datetime value.")
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _serialize_order(order):
    return {
        "id": order.name,
        "public_order_ref": order.get("custom_ch_public_order_ref"),
        "client_reference": order.get("custom_ch_client_ref"),
        "order_type": order.get("custom_ch_order_type"),
        "table_number": order.get("custom_ch_table_number"),
        "status": order.get("custom_ch_restaurant_status"),
        "docstatus": order.docstatus,
        "created_at": _to_utc_iso(order.creation) if order.creation else None,
        "expires_at_utc": order.get("custom_ch_expires_at_utc"),
        "items": [
            {
                "sales_order_item": item.name,
                "item_code": item.item_code,
                "item_name": item.item_name,
                "quantity": item.qty,
                "rate": item.rate,
                "amount": item.amount,
            }
            for item in order.items
        ],
        "total": order.grand_total,
        "currency": order.currency,
        "payment_attempt": order.get("custom_ch_payment_attempt"),
        "payment_status": _customer_payment_status(order),
        "payment_entry": (
            frappe.db.get_value("Payment Attempt", order.custom_ch_payment_attempt, "payment_entry")
            if order.get("custom_ch_payment_attempt")
            else None
        ),
        "payment_method": (
            frappe.db.get_value("Payment Attempt", order.custom_ch_payment_attempt, "payment_method")
            if order.get("custom_ch_payment_attempt")
            else None
        ),
        "stock_entry": order.get("custom_ch_stock_entry"),
        "sales_invoice": order.get("custom_ch_sales_invoice"),
        "acceptance_operation": order.get("custom_ch_acceptance_operation_key"),
        "acceptance_status": order.get("custom_ch_acceptance_status"),
        "accepted_at": (
            _to_utc_iso(order.custom_ch_kitchen_accepted_at)
            if order.get("custom_ch_kitchen_accepted_at")
            else None
        ),
        "accepted_by": order.get("custom_ch_kitchen_accepted_by"),
        "rejected_at": (
            _to_utc_iso(order.custom_ch_kitchen_rejected_at)
            if order.get("custom_ch_kitchen_rejected_at")
            else None
        ),
        "rejected_by": order.get("custom_ch_kitchen_rejected_by"),
        "rejection_reason": order.get("custom_ch_kitchen_rejection_reason"),
        "demo_payment": bool(order.get("custom_ch_demo_payment")),
        "simulated": bool(order.get("custom_ch_demo_payment")),
        "simulation_label": SIMULATION_LABEL if order.get("custom_ch_demo_payment") else None,
    }


def _serialize_payment_attempt(attempt):
    return {
        "sales_order": attempt.sales_order,
        "payment_attempt": attempt.name,
        "payment_method": attempt.payment_method,
        "payment_status": attempt.status,
        "amount": attempt.amount,
        "gross_total": attempt.get("gross_total") or attempt.amount,
        "discount_type": attempt.get("discount_type") or "NONE",
        "discount_id_verified": bool(attempt.get("discount_id_verified")),
        "vat_exempt_sales": attempt.get("vat_exempt_sales") or 0,
        "discount_amount": attempt.get("discount_amount") or 0,
        "net_amount_payable": attempt.get("net_amount_payable") or attempt.amount,
        "cash_tendered": attempt.cash_tendered,
        "change_due": attempt.change_due,
        "currency": attempt.currency,
        "payment_entry": attempt.payment_entry,
        "simulated": bool(attempt.is_simulated),
        "financial_settlement": bool(
            not attempt.is_simulated and attempt.status == "Confirmed"
        ),
        "simulation_label": SIMULATION_LABEL if attempt.is_simulated else None,
    }


def _serialize_checklist(task):
    item = frappe.db.get_value(
        "Sales Order Item",
        task.sales_order_item,
        ["item_code", "item_name", "parent", "parenttype"],
        as_dict=True,
    )
    if not item or item.parent != task.sales_order or item.parenttype != "Sales Order":
        frappe.throw(_("Checklist item does not belong to its Sales Order."), frappe.DoesNotExistError)
    return {
        "id": task.name,
        "sales_order": task.sales_order,
        "sales_order_item": task.sales_order_item,
        "item_code": item.item_code,
        "item_name": item.item_name,
        "task_label": task.task_label,
        "is_required": bool(task.is_required),
        "is_complete": bool(task.is_complete),
        "position": int(task.get("idx") or 0),
        "completed_by": task.completed_by,
        "completed_at": _to_utc_iso(task.completed_at) if task.completed_at else None,
    }


def _serialize_kitchen_queue_order(order):
    checklist_rows = frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": order.name, "is_required": 1},
        fields=[
            "name",
            "sales_order_item",
            "task_label",
            "is_required",
            "is_complete",
            "idx",
        ],
        order_by="idx asc, creation asc, name asc",
    )
    order_item_names = {item.name for item in order.items}
    checklist_by_item = {}
    for row in checklist_rows:
        if row.sales_order_item not in order_item_names:
            frappe.throw(_("Checklist item does not belong to its Sales Order."), frappe.DoesNotExistError)
        checklist_by_item.setdefault(row.sales_order_item, []).append(
            {
                "id": row.name,
                "task_label": row.task_label,
                "is_required": bool(row.is_required),
                "is_complete": bool(row.is_complete),
                "position": int(row.get("idx") or 0),
            }
        )
    return {
        "order_id": order.name,
        "public_order_number": order.get("custom_ch_public_order_ref"),
        "display_order_number": _display_order_number(order.name),
        "status": order.get("custom_ch_restaurant_status"),
        "order_type": order.get("custom_ch_order_type"),
        "created_at": _to_utc_iso(order.creation) if order.creation else None,
        "items": [
            {
                "item_code": item.item_code,
                "item_name": item.item_name,
                "quantity": item.qty,
                "checklists": checklist_by_item.get(item.name, []),
            }
            for item in order.items
        ],
    }


def _parse_checklist_completion(value):
    if value is True or (type(value) is int and value == 1) or value == "1":
        return 1
    if value is False or (type(value) is int and value == 0) or value == "0":
        return 0
    frappe.throw(_("Checklist completion must be a boolean."), frappe.ValidationError)


def _parse_kitchen_page_size(value):
    return _parse_page_size(value, "Kitchen queue")


def _parse_page_size(value, label):
    if type(value) is int:
        page_size = value
    elif isinstance(value, str) and re.fullmatch(r"[1-9]\d*", value):
        page_size = int(value)
    else:
        frappe.throw(
            _("{0} limit must be an integer from 1 to 50.").format(label),
            frappe.ValidationError,
        )
    if page_size < 1 or page_size > 50:
        frappe.throw(
            _("{0} limit must be an integer from 1 to 50.").format(label),
            frappe.ValidationError,
        )
    return page_size


def _validate_order_transition_request(order, operation, reason, idempotency_key):
    reason = str(reason or "").strip()
    if not reason or len(reason) > 500:
        frappe.throw(
            _("A reason from 1 to 500 characters is required."),
            frappe.ValidationError,
        )
    idempotency_key = str(idempotency_key or "").strip()
    if not PAYMENT_IDEMPOTENCY_RE.fullmatch(idempotency_key):
        frappe.throw(_("A valid idempotency key is required."), frappe.ValidationError)
    canonical = json.dumps(
        {
            "operation": operation,
            "order_id": order.name,
            "reason": reason,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return (
        reason,
        hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest(),
        hashlib.sha256(canonical.encode("utf-8")).hexdigest(),
    )


def _find_order_transition_replay(order, event_name, key_hash, payload_hash):
    comments = frappe.get_all(
        "Comment",
        filters={
            "reference_doctype": "Sales Order",
            "reference_name": order.name,
            "comment_type": "Info",
            "content": ["like", f"%{key_hash}%"],
        },
        fields=["content"],
        order_by="creation desc",
        limit_page_length=50,
    )
    expected_status = STATUS_HISTORY_EVENT_STATES[event_name]
    for comment in comments:
        try:
            record = json.loads(comment.content)
        except (TypeError, ValueError, json.JSONDecodeError):
            continue
        if not isinstance(record, dict) or record.get("event") != event_name:
            continue
        details = record.get("details")
        if (
            not isinstance(details, dict)
            or details.get("idempotency_key_hash") != key_hash
        ):
            continue
        if not hmac.compare_digest(str(details.get("payload_hash") or ""), payload_hash):
            frappe.throw(
                _("The idempotency key was already used with a different request."),
                frappe.ValidationError,
            )
        occurred_at = record.get("occurred_at_utc")
        if not isinstance(occurred_at, str):
            frappe.throw(
                _("The prior order transition cannot be safely replayed."),
                frappe.ValidationError,
            )
        return {
            "order_id": order.name,
            "status": expected_status,
            "updated_at": occurred_at,
        }
    return None


def _encode_kitchen_cursor(creation, order_id):
    return _encode_cursor(creation, order_id)


def _encode_cursor(creation, record_id):
    value = json.dumps(
        [creation.isoformat(timespec="microseconds"), str(record_id)],
        separators=(",", ":"),
    ).encode("utf-8")
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _bound_cursor_scope(operation, **filters):
    value = json.dumps(
        [operation, filters],
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(value).hexdigest()


def _encode_bound_cursor(creation, record_id, scope):
    value = json.dumps(
        {
            "version": 1,
            "scope": scope,
            "creation": creation.isoformat(timespec="microseconds"),
            "record_id": str(record_id),
        },
        separators=(",", ":"),
    ).encode("utf-8")
    cursor = base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")
    if len(cursor) > 512:
        frappe.throw(_("The cursor could not be generated."), frappe.ValidationError)
    return cursor


def _decode_bound_cursor(cursor, label, expected_scope):
    if not isinstance(cursor, str) or not cursor or len(cursor) > 512:
        frappe.throw(_("{0} cursor is invalid.").format(label), frappe.ValidationError)
    try:
        padding = "=" * (-len(cursor) % 4)
        raw = base64.b64decode(
            (cursor + padding).encode("ascii"),
            altchars=b"-_",
            validate=True,
        )
        value = json.loads(raw.decode("utf-8"))
        creation = datetime.fromisoformat(value["creation"])
        record_id = value["record_id"]
        if (
            not isinstance(value, dict)
            or value.get("version") != 1
            or value.get("scope") != expected_scope
            or creation.tzinfo is not None
            or not isinstance(record_id, str)
            or not record_id
        ):
            raise ValueError("Invalid cursor values.")
    except (UnicodeError, ValueError, TypeError, KeyError, json.JSONDecodeError):
        frappe.throw(_("{0} cursor is invalid.").format(label), frappe.ValidationError)
    return creation, record_id


def _decode_kitchen_cursor(cursor):
    return _decode_cursor(cursor, "Kitchen queue")


def _decode_cursor(cursor, label):
    if not isinstance(cursor, str) or not cursor or len(cursor) > 512:
        frappe.throw(_("{0} cursor is invalid.").format(label), frappe.ValidationError)
    try:
        padding = "=" * (-len(cursor) % 4)
        raw = base64.b64decode(
            (cursor + padding).encode("ascii"),
            altchars=b"-_",
            validate=True,
        )
        creation_value, order_id = json.loads(raw.decode("utf-8"))
        creation = datetime.fromisoformat(creation_value)
        if creation.tzinfo is not None or not isinstance(order_id, str) or not order_id:
            raise ValueError("Invalid cursor values.")
    except (UnicodeError, ValueError, TypeError, json.JSONDecodeError):
        frappe.throw(_("{0} cursor is invalid.").format(label), frappe.ValidationError)
    return creation, order_id


def _parse_utc_query_datetime(value, label):
    if (
        not isinstance(value, str)
        or not value
        or len(value) > 40
        or not re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})",
            value,
        )
    ):
        frappe.throw(_("Order query {0} timestamp is invalid.").format(label), frappe.ValidationError)
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        frappe.throw(_("Order query {0} timestamp is invalid.").format(label), frappe.ValidationError)
    if parsed.tzinfo is None:
        frappe.throw(_("Order query {0} timestamp must include a UTC offset.").format(label), frappe.ValidationError)
    return parsed.astimezone(timezone.utc).replace(tzinfo=None)


def _record_event(order, event, details, actor_user=None, idempotency_key=None):
    if hasattr(order, "get"):
        category = _public_status_category(order.get("custom_ch_restaurant_status"))
        previous_category = order.get("custom_ch_public_status_category") or None
        if category != previous_category and hasattr(order, "db_set"):
            order.db_set(
                {
                    "custom_ch_public_status_category": category or "",
                    "custom_ch_public_status_version": (
                        int(order.get("custom_ch_public_status_version") or 0) + 1
                    ),
                },
                update_modified=False,
            )
    actor = str(actor_user or frappe.session.user or "")
    correlation_id = (
        order.get("custom_ch_public_order_ref")
        or order.get("custom_ch_client_ref")
        or order.name
    ) if hasattr(order, "get") else order.name
    idempotency_key_hash = _audit_idempotency_key_hash(details, idempotency_key)
    record = {
        "event": event,
        "details": details,
        "status": order.get("custom_ch_restaurant_status") if hasattr(order, "get") else None,
        "actor_user": actor,
        "correlation_id": str(correlation_id or order.name),
        "idempotency_key_hash": idempotency_key_hash,
        "effective_roles": sorted(set(frappe.get_roles(actor) or [])),
        "occurred_at_utc": _to_utc_iso(datetime.now(timezone.utc)),
    }
    frappe.get_doc(
        {
            "doctype": "Comment",
            "comment_type": "Info",
            "reference_doctype": "Sales Order",
            "reference_name": order.name,
            "content": frappe.as_json(record),
        }
    ).insert(ignore_permissions=True)
    return record


def _audit_idempotency_key_hash(details, idempotency_key):
    if isinstance(details, dict):
        for fieldname in ("idempotency_key_hash", "operation_key_hash", "payload_hash"):
            value = details.get(fieldname)
            if value:
                return str(value)
    if idempotency_key:
        return hashlib.sha256(str(idempotency_key).encode("utf-8")).hexdigest()
    return None


def _public_status_category(status):
    return {
        "Awaiting Payment": "PAYMENT",
        "Awaiting Kitchen": "PREPARING",
        "Preparing": "PREPARING",
        "Ready": "READY",
    }.get(str(status or ""))


def _notify_reconciliation_user(order, event, details):
    """Send a realtime alert to the configured reconciliation user."""
    recipient = _configured_reconciliation_user()
    if not recipient or recipient.casefold() in {"administrator", "guest"}:
        frappe.log_error(
            title="Crispy Haven reconciliation alert not delivered",
            message=(
                f"No valid `{RECONCILIATION_USER_SETTING}` is configured. "
                f"Event {event} for Sales Order {order.name} requires attention. "
                f"Details: {details}"
            ),
        )
        return False
    if not hasattr(frappe, "publish_realtime"):
        frappe.log_error(
            title="Crispy Haven reconciliation alert not delivered",
            message=(
                f"Realtime notifications are unavailable for event {event} "
                f"on Sales Order {order.name}. Details: {details}"
            ),
        )
        return False
    frappe.publish_realtime(
        event="crispy_haven_reconciliation_required",
        message={
            "event": event,
            "sales_order": order.name,
            "details": details,
            "recipient": recipient,
        },
        user=recipient,
    )
    return True
