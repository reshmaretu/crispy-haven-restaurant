import inspect
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from functools import wraps
from threading import Barrier
from time import sleep
from unittest.mock import patch

import frappe
from frappe.utils import get_system_timezone

from crispy_haven import api
from crispy_haven.site_setup import (
    COMPANY,
    OPERATIONAL_WAREHOUSE,
    STRUCTURAL_WAREHOUSE,
    configure_operational_site,
)
from crispy_haven.site_setup import DISABLE_IF_UNUSED, _warehouse_references

PRICE_LIST = "Standard Selling"
PAYMENT_MODE = "Cash"
KITCHEN_USER_ROLE = "Kitchen Staff"
CASHIER_USER_ROLE = "Cashier"
TEST_ITEM_CODE = "Loyal Item"
TEST_STOCK_QTY = 12
TEST_ORDER_QTY = 2


def configure_isolated_m3_site(run_id):
    _assert_isolated_site(run_id)
    company = frappe.get_doc("Company", COMPANY)
    if (
        company.abbr != "CH"
        or company.country != "Philippines"
        or company.default_currency != "PHP"
    ):
        frappe.throw("The existing isolated company conflicts with the approved project settings.")

    price_list = frappe.get_doc("Price List", PRICE_LIST)
    if not price_list.enabled or not price_list.selling:
        frappe.throw("Standard Selling is missing, disabled, or not a selling price list.")

    item_prices = frappe.get_all(
        "Item Price",
        filters={"price_list": PRICE_LIST},
        fields=["name", "item_code", "price_list_rate", "currency"],
        order_by="name",
    )
    if any(row.currency != price_list.currency for row in item_prices):
        frappe.throw("Existing Standard Selling item-price currencies are inconsistent.")

    price_list_usage = {}
    for doctype, fieldname in (
        ("Sales Order", "selling_price_list"),
        ("Quotation", "selling_price_list"),
        ("Sales Invoice", "selling_price_list"),
        ("Delivery Note", "selling_price_list"),
        ("Pricing Rule", "for_price_list"),
    ):
        price_list_usage[doctype] = frappe.db.count(
            doctype,
            {fieldname: PRICE_LIST},
        )
    if any(price_list_usage.values()):
        frappe.throw(
            f"Refusing to change Standard Selling while transactions reference it: "
            f"{price_list_usage}"
        )

    if (
        frappe.db.count("Stock Entry", {"company": COMPANY})
        or frappe.db.count("Stock Ledger Entry", {"company": COMPANY})
        or frappe.db.count("Stock Reservation Entry", {"warehouse": OPERATIONAL_WAREHOUSE})
    ):
        frappe.throw("Refusing setup because the isolated company already has stock transactions.")

    for warehouse_name in DISABLE_IF_UNUSED:
        if frappe.db.exists("Warehouse", warehouse_name):
            references = _warehouse_references(warehouse_name)
            if references:
                frappe.throw(
                    f"Refusing setup because {warehouse_name} is referenced by {references}."
                )

    old_price_list_currency = price_list.currency
    old_item_prices = [
        {
            "name": row.name,
            "item_code": row.item_code,
            "price_list_rate": row.price_list_rate,
            "currency": row.currency,
        }
        for row in item_prices
    ]

    try:
        if price_list.currency != company.default_currency:
            price_list.currency = company.default_currency
            price_list.save()

        for row in item_prices:
            item_price = frappe.get_doc("Item Price", row.name)
            item_price.save()
            if item_price.price_list_rate != row.price_list_rate:
                frappe.throw(f"ERPNext changed the existing price for {row.item_code}.")

        first_setup = configure_operational_site()
        second_setup = configure_operational_site()
        first_setup_state = {key: value for key, value in first_setup.items() if key != "now_utc"}
        second_setup_state = {key: value for key, value in second_setup.items() if key != "now_utc"}
        if first_setup_state != second_setup_state:
            frappe.throw("Repeated operational-site configuration was not idempotent.")

        company.reload()
        price_list.reload()
        operational = frappe.get_doc("Warehouse", OPERATIONAL_WAREHOUSE)
        if (
            price_list.currency != company.default_currency
            or operational.company != COMPANY
            or operational.warehouse_name != OPERATIONAL_WAREHOUSE
            or operational.parent_warehouse != STRUCTURAL_WAREHOUSE
            or operational.is_group
            or operational.disabled
            or frappe.db.get_value("Company", COMPANY, "default_warehouse")
            != OPERATIONAL_WAREHOUSE
            or not frappe.db.get_single_value("Stock Settings", "enable_stock_reservation")
            or frappe.db.get_single_value("Stock Settings", "allow_negative_stock")
            or get_system_timezone() != "UTC"
        ):
            frappe.throw("The isolated site did not reach the approved M3 configuration.")

        updated_item_prices = frappe.get_all(
            "Item Price",
            filters={"price_list": PRICE_LIST},
            fields=["name", "item_code", "price_list_rate", "currency"],
            order_by="name",
        )
        if len(updated_item_prices) != len(old_item_prices) or any(
            row.currency != company.default_currency
            or row.price_list_rate != old_item_prices[index]["price_list_rate"]
            for index, row in enumerate(updated_item_prices)
        ):
            frappe.throw("Standard Selling item prices did not retain their values and match PHP.")

        frappe.db.commit()
    except Exception:
        frappe.db.rollback()
        raise

    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "database": frappe.conf.get("db_name"),
        "company": COMPANY,
        "company_currency": company.default_currency,
        "warehouse": OPERATIONAL_WAREHOUSE,
        "warehouse_parent": operational.parent_warehouse,
        "timezone": get_system_timezone(),
        "stock_reservation_enabled": True,
        "negative_stock_allowed": False,
        "default_warehouse": OPERATIONAL_WAREHOUSE,
        "price_list": PRICE_LIST,
        "price_list_currency_before": old_price_list_currency,
        "price_list_currency_after": price_list.currency,
        "price_list_usage_before": price_list_usage,
        "item_prices_before": old_item_prices,
        "item_prices_after": [
            {
                "name": row.name,
                "item_code": row.item_code,
                "price_list_rate": row.price_list_rate,
                "currency": row.currency,
            }
            for row in updated_item_prices
        ],
        "setup_rerun_idempotent": True,
    }
    print(frappe.as_json(report, indent=2))
    return report


def prepare_isolated_validation_fixtures(run_id):
    _assert_isolated_site(run_id)
    company = frappe.get_doc("Company", COMPANY)
    operational = frappe.get_doc("Warehouse", OPERATIONAL_WAREHOUSE)
    if (
        company.default_currency != "PHP"
        or operational.company != COMPANY
        or operational.parent_warehouse != STRUCTURAL_WAREHOUSE
        or operational.is_group
        or operational.disabled
        or frappe.db.get_value("Company", COMPANY, "default_warehouse")
        != OPERATIONAL_WAREHOUSE
        or not frappe.db.get_single_value("Stock Settings", "enable_stock_reservation")
        or frappe.db.get_single_value("Stock Settings", "allow_negative_stock")
        or get_system_timezone() != "UTC"
    ):
        frappe.throw("The isolated site is not configured for the approved stock validation.")

    if not all(
        (
            company.default_cash_account,
            company.default_income_account,
            company.default_expense_account,
            company.cost_center,
        )
    ):
        frappe.throw("The isolated company is missing required default accounts or cost center.")

    price_list = frappe.get_doc("Price List", PRICE_LIST)
    if price_list.currency != company.default_currency or not price_list.enabled or not price_list.selling:
        frappe.throw("Standard Selling does not match the enabled PHP company configuration.")

    item = frappe.get_doc("Item", TEST_ITEM_CODE)
    if item.disabled or not item.is_stock_item or not item.is_sales_item:
        frappe.throw(f"The existing ERPNext test item {TEST_ITEM_CODE} is not usable.")
    item_prices = frappe.get_all(
        "Item Price",
        filters={"item_code": TEST_ITEM_CODE, "price_list": PRICE_LIST, "selling": 1},
        fields=["name", "price_list_rate", "currency", "uom"],
    )
    if (
        len(item_prices) != 1
        or item_prices[0].currency != company.default_currency
        or item_prices[0].uom != item.stock_uom
        or item_prices[0].price_list_rate <= 0
    ):
        frappe.throw(f"The existing PHP selling price for {TEST_ITEM_CODE} is missing or ambiguous.")
    fixture_rate = item_prices[0].price_list_rate

    customer_group = "Individual"
    territory = "Rest Of The World"
    for doctype, name in (("Customer Group", customer_group), ("Territory", territory)):
        if not frappe.db.exists(doctype, name):
            frappe.throw(f"Required isolated-site fixture {doctype} {name} is missing.")

    customer = frappe.db.get_value(
        "Customer",
        {"customer_name": api.CUSTOMER},
        ["name", "customer_type", "customer_group", "territory", "disabled"],
        as_dict=True,
    )
    if customer:
        if (
            customer.customer_type != "Individual"
            or customer.customer_group != customer_group
            or customer.territory != territory
            or customer.disabled
        ):
            frappe.throw(f"The existing customer {api.CUSTOMER} conflicts with the validation fixture.")
    else:
        customer = frappe.get_doc(
            {
                "doctype": "Customer",
                "customer_name": api.CUSTOMER,
                "customer_type": "Individual",
                "customer_group": customer_group,
                "territory": territory,
            }
        ).insert()

    payment_account = frappe.db.get_value(
        "Mode of Payment Account",
        {"parent": PAYMENT_MODE, "company": COMPANY},
        "default_account",
    )
    if payment_account != company.default_cash_account:
        frappe.throw("The isolated Cash payment mode does not use the company's default cash account.")

    kitchen_user = _ensure_actor(run_id, "kitchen", KITCHEN_USER_ROLE)
    cashier_user = _ensure_actor(run_id, "cashier", CASHIER_USER_ROLE)
    receipt_marker = f"M3 isolated validation stock receipt {run_id}"
    receipt_names = frappe.get_all(
        "Stock Entry",
        filters={"remarks": receipt_marker},
        fields=["name"],
        limit_page_length=2,
    )

    try:
        if len(receipt_names) > 1:
            frappe.throw("Multiple isolated validation stock receipts already exist.")
        if receipt_names:
            receipt = frappe.get_doc("Stock Entry", receipt_names[0].name)
            if (
                receipt.docstatus != 1
                or receipt.stock_entry_type != "Material Receipt"
                or receipt.company != COMPANY
                or receipt.to_warehouse != OPERATIONAL_WAREHOUSE
                or len(receipt.items) != 1
                or receipt.items[0].item_code != TEST_ITEM_CODE
                or float(receipt.items[0].qty) != TEST_STOCK_QTY
                or float(receipt.items[0].basic_rate) != float(fixture_rate)
                or receipt.items[0].t_warehouse != OPERATIONAL_WAREHOUSE
            ):
                frappe.throw("The existing isolated validation stock receipt conflicts with its fixture.")
        else:
            existing_bin = frappe.db.get_value(
                "Bin",
                {"item_code": TEST_ITEM_CODE, "warehouse": OPERATIONAL_WAREHOUSE},
                ["actual_qty", "reserved_stock"],
                as_dict=True,
            )
            if existing_bin or frappe.db.exists(
                "Stock Ledger Entry",
                {"item_code": TEST_ITEM_CODE, "warehouse": OPERATIONAL_WAREHOUSE},
            ):
                frappe.throw("Unexpected inventory exists for the isolated validation item.")

            receipt = frappe.get_doc(
                {
                    "doctype": "Stock Entry",
                    "stock_entry_type": "Material Receipt",
                    "purpose": "Material Receipt",
                    "company": COMPANY,
                    "to_warehouse": OPERATIONAL_WAREHOUSE,
                    "remarks": receipt_marker,
                    "items": [
                        {
                            "item_code": TEST_ITEM_CODE,
                            "qty": TEST_STOCK_QTY,
                            "t_warehouse": OPERATIONAL_WAREHOUSE,
                            "basic_rate": fixture_rate,
                        }
                    ],
                }
            )
            receipt.insert()
            receipt.submit()

        receipt_ledger = frappe.get_all(
            "Stock Ledger Entry",
            filters={"voucher_type": "Stock Entry", "voucher_no": receipt.name},
            fields=["item_code", "actual_qty", "warehouse"],
        )
        if (
            len(receipt_ledger) != 1
            or receipt_ledger[0].item_code != TEST_ITEM_CODE
            or float(receipt_ledger[0].actual_qty) != TEST_STOCK_QTY
            or receipt_ledger[0].warehouse != OPERATIONAL_WAREHOUSE
        ):
            frappe.throw("The isolated stock receipt did not create the expected positive stock ledger entry.")
        frappe.db.commit()
    except Exception:
        frappe.db.rollback()
        raise

    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "database": frappe.conf.get("db_name"),
        "company": COMPANY,
        "item_code": TEST_ITEM_CODE,
        "customer": api.CUSTOMER,
        "price_list": PRICE_LIST,
        "price_list_rate_preserved": fixture_rate,
        "currency": company.default_currency,
        "stock_receipt": receipt.name,
        "receipt_created_in_this_call": not bool(receipt_names),
        "stock_receipt_quantity": TEST_STOCK_QTY,
        "stock_receipt_valuation_rate": fixture_rate,
        "kitchen_user": kitchen_user,
        "cashier_user": cashier_user,
        "bin_after_receipt": _bin_snapshot(TEST_ITEM_CODE),
        "stock_ledger_rows": [dict(row) for row in receipt_ledger],
    }
    print(frappe.as_json(report, indent=2))
    return report


def run_persistent_acceptance(run_id):
    _assert_isolated_site(run_id)
    client_reference = f"M3-{run_id}-MAIN"
    payment_key = f"M3-{run_id}-PAYMENT"
    rejection_reference = f"M3-{run_id}-REJECTION"
    existing_order_name = frappe.db.get_value(
        "Sales Order",
        {"custom_ch_client_ref": client_reference},
        "name",
    )
    existing_rejection_name = frappe.db.get_value(
        "Sales Order",
        {"custom_ch_client_ref": rejection_reference},
        "name",
    )
    existing_rejection_completed = False
    other_active_reservations = []
    if existing_rejection_name:
        rejection_doc = frappe.get_doc("Sales Order", existing_rejection_name)
        other_active_reservations = frappe.get_all(
            "Stock Reservation Entry",
            filters={
                "voucher_type": "Sales Order",
                "voucher_no": existing_rejection_name,
                "docstatus": 1,
            },
            fields=["name", "warehouse", "reserved_qty"],
        )
        if rejection_doc.docstatus == 1 and rejection_doc.custom_ch_restaurant_status in (
            "Awaiting Payment",
            "Awaiting Kitchen",
        ):
            if (
                len(other_active_reservations) != 1
                or other_active_reservations[0].warehouse != OPERATIONAL_WAREHOUSE
                or float(other_active_reservations[0].reserved_qty) != 1
            ):
                frappe.throw("The existing rejection-test order has an unexpected active reservation.")
        elif (
            rejection_doc.docstatus != 1
            or rejection_doc.custom_ch_restaurant_status != "Rejected"
        ):
            frappe.throw("The existing rejection-test order is outside the safe resume state.")
        elif other_active_reservations:
            frappe.throw("The rejected test order unexpectedly retains an active reservation.")
        else:
            existing_rejection_completed = True
    other_reserved_qty = sum(
        float(row.reserved_qty) for row in other_active_reservations
    )
    fixture = prepare_isolated_validation_fixtures(run_id)
    item_code = TEST_ITEM_CODE
    kitchen_user = fixture["kitchen_user"]
    cashier_user = fixture["cashier_user"]
    receipt_name = fixture["stock_receipt"]
    current_bin = _bin_snapshot(item_code)
    if existing_order_name:
        existing_doc = frappe.get_doc("Sales Order", existing_order_name)
        if (
            existing_doc.docstatus != 1
            or existing_doc.custom_ch_restaurant_status
            not in ("Awaiting Payment", "Awaiting Kitchen", "Preparing", "Ready", "Completed")
        ):
            frappe.throw(
                f"The existing M3 order {existing_order_name} is outside the safe resume state."
            )
        if existing_doc.custom_ch_restaurant_status in (
            "Awaiting Kitchen",
            "Preparing",
            "Ready",
            "Completed",
        ):
            attempt_name = frappe.db.get_value(
                "Payment Attempt",
                {"idempotency_key": payment_key},
                "name",
            )
            if not attempt_name or existing_doc.custom_ch_payment_attempt != attempt_name:
                frappe.throw("The existing paid M3 order has an unexpected payment attempt.")
        if existing_doc.custom_ch_restaurant_status in ("Preparing", "Ready", "Completed"):
            if (
                not existing_doc.custom_ch_stock_entry
                or not existing_doc.custom_ch_sales_invoice
                or current_bin["actual_qty"] != TEST_STOCK_QTY - TEST_ORDER_QTY
                or current_bin["reserved_stock"] != other_reserved_qty
            ):
                frappe.throw("The existing accepted M3 order is not in the expected persisted state.")
        elif (
            existing_doc.custom_ch_stock_entry
            or existing_doc.custom_ch_sales_invoice
            or current_bin["actual_qty"] != TEST_STOCK_QTY
            or current_bin["reserved_stock"] != TEST_ORDER_QTY + other_reserved_qty
        ):
            frappe.throw("The existing unpaid or paid M3 order has unexpected stock or invoice state.")
        if (
            existing_doc.custom_ch_restaurant_status == "Awaiting Payment"
            and existing_doc.custom_ch_payment_attempt
        ):
            frappe.throw("The unpaid M3 order unexpectedly has a payment attempt.")
        before_order = {
            "actual_qty": float(TEST_STOCK_QTY),
            "reserved_stock": 0.0,
            "available_qty": float(TEST_STOCK_QTY),
        }
    else:
        if current_bin["actual_qty"] != TEST_STOCK_QTY or current_bin["reserved_stock"] != 0:
            frappe.throw(f"Unexpected disposable stock baseline: {current_bin}")
        before_order = current_bin

    order = api.create_order(
        [{"item_code": item_code, "qty": TEST_ORDER_QTY}],
        "Take-out",
        client_reference,
    )
    sales_order = order["id"]
    frappe.db.commit()
    duplicate_order = api.create_order(
        [{"item_code": item_code, "qty": TEST_ORDER_QTY}],
        "Take-out",
        client_reference,
    )
    if duplicate_order["id"] != sales_order:
        frappe.throw("Duplicate order creation did not return the original Sales Order.")
    frappe.db.commit()

    order_expiry_seconds = _expiry_delta_seconds(order)
    if not 599 <= order_expiry_seconds <= 601:
        frappe.throw(f"Unexpected order expiry interval: {order_expiry_seconds} seconds.")

    reservation_entries = frappe.get_all(
        "Stock Reservation Entry",
        filters={
            "voucher_type": "Sales Order",
            "voucher_no": sales_order,
        },
        fields=["name", "warehouse", "reserved_qty", "docstatus"],
    )
    active_reservations = [row for row in reservation_entries if row.docstatus == 1]
    if existing_order_name and existing_doc.custom_ch_restaurant_status in (
        "Preparing",
        "Ready",
        "Completed",
    ):
        after_reservation = {
            "actual_qty": float(TEST_STOCK_QTY),
            "reserved_stock": float(TEST_ORDER_QTY),
            "available_qty": float(TEST_STOCK_QTY - TEST_ORDER_QTY),
        }
        reservation_verified = (
            len(reservation_entries) == 1
            and reservation_entries[0].docstatus == 2
            and reservation_entries[0].warehouse == OPERATIONAL_WAREHOUSE
            and float(reservation_entries[0].reserved_qty) == TEST_ORDER_QTY
        )
    else:
        after_reservation = _bin_snapshot(item_code)
        reservation_verified = (
            after_reservation["actual_qty"] == TEST_STOCK_QTY
            and after_reservation["reserved_stock"] == TEST_ORDER_QTY
            and len(active_reservations) == 1
            and active_reservations[0].warehouse == OPERATIONAL_WAREHOUSE
            and float(active_reservations[0].reserved_qty) == TEST_ORDER_QTY
        )
    if not reservation_verified:
        frappe.throw(
            f"Reservation did not reconcile with Bin: bin={after_reservation}, "
            f"reservations={reservation_entries}"
        )

    payment = api.record_payment(
        sales_order,
        PAYMENT_MODE,
        payment_key,
        cashier_user,
        cash_tendered=order["total"],
        cash_received_confirmed=True,
        reference_no=payment_key,
    )
    frappe.db.commit()
    payment_retry = api.record_payment(
        sales_order,
        PAYMENT_MODE,
        payment_key,
        cashier_user,
        cash_tendered=order["total"],
        cash_received_confirmed=True,
        reference_no=payment_key,
    )
    if payment_retry["payment_attempt"] != payment["payment_attempt"]:
        frappe.throw("Payment retry did not return the original idempotent attempt.")
    frappe.db.commit()

    # Commit, then intentionally ignore the first response to model an uncertain client outcome.
    api.accept_order(sales_order, kitchen_user)
    frappe.db.commit()
    accepted = api.accept_order(sales_order, kitchen_user)
    frappe.db.commit()

    stock_entry = accepted["stock_entry"]
    invoice_name = accepted["sales_invoice"]
    after_acceptance = _bin_snapshot(item_code)
    active_reservations_after = frappe.get_all(
        "Stock Reservation Entry",
        filters={
            "voucher_type": "Sales Order",
            "voucher_no": sales_order,
            "docstatus": 1,
        },
        fields=["name"],
    )
    ledger_rows = frappe.get_all(
        "Stock Ledger Entry",
        filters={
            "voucher_type": "Stock Entry",
            "voucher_no": stock_entry,
            "item_code": item_code,
        },
        fields=["actual_qty", "qty_after_transaction", "warehouse"],
    )
    linked_issues = frappe.get_all(
        "Stock Entry",
        filters={"custom_ch_sales_order": sales_order, "docstatus": 1},
        fields=["name"],
    )
    invoice = frappe.get_doc("Sales Invoice", invoice_name)
    if (
        accepted["status"] not in ("Preparing", "Ready", "Completed")
        or after_acceptance["actual_qty"] != TEST_STOCK_QTY - TEST_ORDER_QTY
        or after_acceptance["reserved_stock"] != other_reserved_qty
        or active_reservations_after
        or len(ledger_rows) != 1
        or float(ledger_rows[0].actual_qty) != -TEST_ORDER_QTY
        or ledger_rows[0].warehouse != OPERATIONAL_WAREHOUSE
        or len(linked_issues) != 1
        or invoice.docstatus != 1
        or invoice.update_stock != 0
        or not api._invoice_has_reconciled_advance(invoice, sales_order)
        or float(invoice.outstanding_amount) != 0
    ):
        frappe.throw(
            "Kitchen acceptance failed its ledger, reservation, invoice, or advance checks."
        )

    payment_attempt = frappe.get_doc("Payment Attempt", payment["payment_attempt"])
    payment_operation_key = (
        f"{payment_attempt.accounting_operation_id}:"
        f"{int(payment_attempt.accounting_retry_count or 0)}"
    )
    duplicate_check = {
        "order_created_events": _count_order_events(sales_order, "order_created"),
        "payment_events": _count_order_events(sales_order, "payment_advance_confirmed"),
        "kitchen_accepted_events": _count_order_events(sales_order, "kitchen_accepted"),
        "payment_attempts": frappe.db.count("Payment Attempt", {"idempotency_key": payment_key}),
        "payment_entries": frappe.db.count(
            "Payment Entry",
            {"custom_ch_payment_operation_key": payment_operation_key},
        ),
        "stock_entries": frappe.db.count(
            "Stock Entry",
            {"custom_ch_sales_order": sales_order, "docstatus": 1},
        ),
    }
    if any(value != 1 for value in duplicate_check.values()):
        frappe.throw(
            "A duplicate request created duplicate workflow events or accounting documents: "
            f"{duplicate_check}"
        )

    tasks = frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": sales_order},
        fields=["name", "is_complete"],
    )
    if not tasks:
        frappe.throw("The accepted order has no Kitchen checklist tasks.")

    if accepted["status"] == "Preparing":
        try:
            api.mark_ready(sales_order, kitchen_user)
        except frappe.ValidationError:
            incomplete_checklist_rejected = True
        else:
            frappe.throw("Kitchen READY succeeded while required checklist items were incomplete.")
    else:
        if any(not task.is_complete for task in tasks):
            frappe.throw("The previously advanced M3 order has incomplete Kitchen checklist items.")
        incomplete_checklist_rejected = True

    try:
        api.complete_order(sales_order, kitchen_user)
    except frappe.PermissionError:
        kitchen_handover_rejected = True
    else:
        frappe.throw("Kitchen Staff completed the order without Cashier authorization.")

    try:
        api.modify_order(
            sales_order,
            [{"item_code": item_code, "qty": TEST_ORDER_QTY}],
            cashier_user,
        )
    except frappe.ValidationError:
        post_acceptance_modification_rejected = True
    else:
        frappe.throw("An order was modified after Kitchen acceptance.")

    try:
        api.void_order(
            sales_order,
            "M3 validation post-completion void rejection.",
            f"M3-{run_id}-VOID-REJECT",
            cashier_user,
        )
    except frappe.ValidationError:
        post_acceptance_void_rejected = True
    else:
        frappe.throw("An order was voided after Kitchen acceptance.")

    if accepted["status"] == "Preparing":
        for task in tasks:
            api.update_checklist(sales_order, task.name, 1, kitchen_user)
        frappe.db.commit()
        ready = api.mark_ready(sales_order, kitchen_user)
        frappe.db.commit()
        completed = api.complete_order(sales_order, cashier_user)
        frappe.db.commit()
    elif accepted["status"] == "Ready":
        ready = accepted
        completed = api.complete_order(sales_order, cashier_user)
        frappe.db.commit()
    else:
        ready = {"status": "Ready"}
        completed = accepted
    if ready["status"] != "Ready" or completed["status"] != "Completed":
        frappe.throw("Kitchen READY or Cashier handover did not reach the expected status.")

    refund_reason = "Synthetic isolated full-refund acceptance validation."
    refund_idempotency_key = f"M3-{run_id}-FULL-REFUND"
    refund = api.refund_order(
        sales_order,
        refund_reason,
        refund_idempotency_key,
        True,
        cashier_user,
    )
    frappe.db.commit()
    refund_replay = api.refund_order(
        sales_order,
        refund_reason,
        refund_idempotency_key,
        True,
        cashier_user,
    )
    frappe.db.commit()
    refund_credit_note = frappe.get_doc("Sales Invoice", refund["refund"]["credit_note"])
    refund_payment_entry = frappe.get_doc("Payment Entry", refund["refund"]["payment_entry"])
    after_refund = _bin_snapshot(item_code)
    if (
        refund["payment_status"] != "REFUNDED"
        or refund["replayed"]
        or refund_replay["replayed"] is not True
        or refund_replay["refund"] != refund["refund"]
        or refund_credit_note.docstatus != 1
        or not refund_credit_note.is_return
        or refund_credit_note.update_stock != 0
        or refund_credit_note.return_against != invoice_name
        or refund_payment_entry.docstatus != 1
        or refund_payment_entry.payment_type != "Pay"
        or refund_payment_entry.custom_ch_payment_operation_key
        != f"refund:{refund_credit_note.custom_ch_refund_operation_key}:payment"
        or float(refund_credit_note.grand_total) != -float(invoice.grand_total)
        or float(refund_credit_note.outstanding_amount) != 0
        or after_refund["actual_qty"] != after_acceptance["actual_qty"]
        or after_refund["reserved_stock"] != after_acceptance["reserved_stock"]
        or frappe.db.count(
            "Sales Invoice",
            {"custom_ch_refund_operation_key": refund_credit_note.custom_ch_refund_operation_key},
        ) != 1
        or frappe.db.count(
            "Payment Entry",
            {"custom_ch_payment_operation_key": refund_payment_entry.custom_ch_payment_operation_key},
        ) != 1
        or _count_order_events(sales_order, "refund_completed") != 1
    ):
        frappe.throw("Full refund replay, accounting, audit, or no-restock verification failed.")

    rejected_order = api.create_order(
        [{"item_code": item_code, "qty": 1}],
        "Take-out",
        rejection_reference,
    )
    frappe.db.commit()
    rejection_payment_key = f"M3-{run_id}-REJECTION-PAYMENT"
    rejection_payment = api.record_payment(
        rejected_order["id"],
        PAYMENT_MODE,
        rejection_payment_key,
        cashier_user,
        cash_tendered=rejected_order["total"],
        cash_received_confirmed=True,
        reference_no=rejection_payment_key,
    )
    frappe.db.commit()
    rejection_payment_retry = api.record_payment(
        rejected_order["id"],
        PAYMENT_MODE,
        rejection_payment_key,
        cashier_user,
        cash_tendered=rejected_order["total"],
        cash_received_confirmed=True,
        reference_no=rejection_payment_key,
    )
    if rejection_payment_retry["payment_attempt"] != rejection_payment["payment_attempt"]:
        frappe.throw("Rejection-order payment retry did not return its original attempt.")
    frappe.db.commit()
    before_rejection = _bin_snapshot(item_code)
    rejection_reason = "Isolated M3 rejection workflow verification."
    rejection_idempotency_key = f"M3-{run_id}-REJECTION"
    rejection_result = api.reject_order(
        rejected_order["id"],
        rejection_reason,
        rejection_idempotency_key,
        kitchen_user,
    )
    frappe.db.commit()
    rejection_replay = api.reject_order(
        rejected_order["id"],
        rejection_reason,
        rejection_idempotency_key,
        kitchen_user,
    )
    frappe.db.commit()
    rejected_doc = frappe.get_doc("Sales Order", rejected_order["id"])
    after_rejection = _bin_snapshot(item_code)
    rejection_payment_entry = frappe.get_doc("Payment Entry", rejection_payment["payment_entry"])
    rejection_payment_attempt = frappe.get_doc("Payment Attempt", rejection_payment["payment_attempt"])
    rejection_payment_operation_key = (
        f"{rejection_payment_attempt.accounting_operation_id}:"
        f"{int(rejection_payment_attempt.accounting_retry_count or 0)}"
    )
    rejection_reservations = frappe.get_all(
        "Stock Reservation Entry",
        filters={
            "voucher_type": "Sales Order",
            "voucher_no": rejected_order["id"],
            "docstatus": 1,
        },
        fields=["name", "reserved_qty", "warehouse"],
    )
    rejection_stock_entries = frappe.get_all(
        "Stock Entry",
        filters={"custom_ch_sales_order": rejected_order["id"], "docstatus": 1},
        fields=["name"],
    )
    rejection_invoice_items = frappe.get_all(
        "Sales Invoice Item",
        filters={"sales_order": rejected_order["id"]},
        fields=["parent"],
        limit_page_length=2,
    )
    rejection_comments = frappe.get_all(
        "Comment",
        filters={
            "reference_doctype": "Sales Order",
            "reference_name": rejected_order["id"],
            "comment_type": "Info",
        },
        fields=["content"],
    )
    rejection_events = []
    for comment in rejection_comments:
        content = str(comment.content or "").lstrip()
        if not content.startswith("{"):
            continue
        event = frappe.parse_json(content)
        if isinstance(event, dict) and event.get("event") == "kitchen_rejected":
            rejection_events.append(event)
    rejection_details = rejection_events[0].get("details", {}) if len(rejection_events) == 1 else {}
    rejection_acceptance_blocked = False
    try:
        api.accept_order(rejected_order["id"], kitchen_user)
    except frappe.ValidationError:
        rejection_acceptance_blocked = True
    else:
        frappe.throw("Kitchen acceptance unexpectedly succeeded after paid-order rejection.")
    rejection_handover_blocked = False
    try:
        api.complete_order(rejected_order["id"], cashier_user)
    except frappe.ValidationError:
        rejection_handover_blocked = True
    else:
        frappe.throw("Cashier handover unexpectedly succeeded after paid-order rejection.")
    if (
        rejection_result != rejection_replay
        or rejection_result.get("order_id") != rejected_order["id"]
        or rejection_result.get("status") != "Rejected"
        or rejected_doc.docstatus != 1
        or rejected_doc.custom_ch_restaurant_status != "Rejected"
        or rejected_doc.custom_ch_kitchen_rejection_reason != rejection_reason
        or rejected_doc.custom_ch_kitchen_rejected_by != kitchen_user
        or after_rejection["actual_qty"] != before_rejection["actual_qty"]
        or after_rejection["reserved_stock"]
        != before_rejection["reserved_stock"] - (0 if existing_rejection_completed else 1)
        or after_rejection["available_qty"]
        != before_rejection["available_qty"] + (0 if existing_rejection_completed else 1)
        or rejection_payment_entry.docstatus != 1
        or rejection_payment_entry.payment_type != "Receive"
        or rejection_payment_entry.mode_of_payment != PAYMENT_MODE
        or float(rejection_payment_entry.paid_amount) != float(rejected_order["total"])
        or api._payment_entry_sales_order_allocation(
            rejection_payment_entry.name, rejected_order["id"]
        ) != float(rejected_order["total"])
        or frappe.db.count("Payment Attempt", {"idempotency_key": rejection_payment_key}) != 1
        or frappe.db.count(
            "Payment Entry",
            {"custom_ch_payment_operation_key": rejection_payment_operation_key},
        ) != 1
        or frappe.db.count(
            "Payment Entry",
            {"custom_ch_payment_attempt": rejection_payment_attempt.name},
        ) != 1
        or rejection_reservations
        or rejection_stock_entries
        or rejected_doc.custom_ch_sales_invoice
        or rejection_invoice_items
        or _count_order_events(rejected_order["id"], "kitchen_rejected") != 1
        or rejection_details.get("reason") != rejection_reason
        or float(rejection_details.get("submitted_advance_amount", 0))
        != float(rejected_order["total"])
        or rejection_details.get("payment_reconciliation_required") is not True
        or not rejection_acceptance_blocked
        or not rejection_handover_blocked
    ):
        frappe.throw(
            "Paid-order Kitchen rejection did not preserve the advance, release only the reservation, "
            "and block acceptance/handover: "
            + frappe.as_json({
                "rejection_result": rejection_result,
                "rejection_replay": rejection_replay,
                "bin_before": before_rejection,
                "bin_after": after_rejection,
                "reservation_rows": rejection_reservations,
                "stock_entries": rejection_stock_entries,
                "invoice_items": rejection_invoice_items,
                "payment_entry": rejection_payment_entry.name,
                "rejection_events": rejection_events,
                "acceptance_blocked": rejection_acceptance_blocked,
                "handover_blocked": rejection_handover_blocked,
            })
        )

    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "company": COMPANY,
        "warehouse": OPERATIONAL_WAREHOUSE,
        "structural_warehouse": STRUCTURAL_WAREHOUSE,
        "timezone": get_system_timezone(),
        "stock_receipt": receipt_name,
        "item_code": item_code,
        "sales_order": sales_order,
        "duplicate_create_order_same_sales_order": True,
        "payment_attempt": payment["payment_attempt"],
        "payment_entry": payment["payment_entry"],
        "payment_retry_same_attempt": True,
        "payment_events_exactly_once": True,
        "order_expiry_seconds": order_expiry_seconds,
        "bin_before_order": before_order,
        "bin_after_reservation": after_reservation,
        "bin_after_acceptance": after_acceptance,
        "active_reservations_before_acceptance": active_reservations,
        "reservation_entries": [dict(row) for row in reservation_entries],
        "reservation_pre_acceptance_reconciliation_verified": reservation_verified,
        "active_reservations_after_acceptance": active_reservations_after,
        "stock_entry": stock_entry,
        "stock_ledger_rows": [dict(row) for row in ledger_rows],
        "uncertain_acceptance_response_retry_same_documents": True,
        "duplicate_acceptance_events_exactly_once": True,
        "submitted_sales_invoice": invoice_name,
        "invoice_update_stock": invoice.update_stock,
        "invoice_outstanding": invoice.outstanding_amount,
        "advance_reconciled": api._invoice_has_reconciled_advance(invoice, sales_order),
        "full_refund_status": refund["payment_status"],
        "full_refund_reason": refund_reason,
        "full_refund_credit_note": refund_credit_note.name,
        "full_refund_credit_note_amount": float(refund_credit_note.grand_total),
        "full_refund_payment_entry": refund_payment_entry.name,
        "full_refund_payment_entry_type": refund_payment_entry.payment_type,
        "full_refund_idempotent_replay": refund_replay["replayed"],
        "full_refund_audit_events": _count_order_events(sales_order, "refund_completed"),
        "stock_unchanged_after_full_refund": after_refund == after_acceptance,
        "incomplete_checklist_ready_rejected": incomplete_checklist_rejected,
        "kitchen_handover_rejected": kitchen_handover_rejected,
        "post_acceptance_modification_rejected": post_acceptance_modification_rejected,
        "post_acceptance_void_rejected": post_acceptance_void_rejected,
        "ready_status": ready["status"],
        "handover_status": completed["status"],
        "kitchen_actor": kitchen_user,
        "cashier_actor": cashier_user,
        "rejected_sales_order": rejected_order["id"],
        "rejection_succeeded_with_advance": True,
        "rejection_actor": kitchen_user,
        "rejection_payment_attempt": rejection_payment["payment_attempt"],
        "rejection_payment_entry": rejection_payment["payment_entry"],
        "rejection_payment_retry_same_attempt": True,
        "rejection_advance_preserved_for_manual_reconciliation": rejection_payment_entry.docstatus == 1,
        "rejection_reservation_released": not rejection_reservations,
        "rejection_stock_unchanged": after_rejection["actual_qty"] == before_rejection["actual_qty"],
        "rejection_acceptance_blocked": rejection_acceptance_blocked,
        "rejection_handover_blocked": rejection_handover_blocked,
    }
    frappe.db.commit()
    print(frappe.as_json(report, indent=2))
    return report


def run_concurrency_validation(run_id):
    _assert_isolated_site(run_id)
    fixture = prepare_isolated_validation_fixtures(run_id)
    item_code = TEST_ITEM_CODE
    kitchen_user = fixture["kitchen_user"]
    cashier_user = fixture["cashier_user"]
    before_concurrent = _bin_snapshot(item_code)
    if before_concurrent["available_qty"] < 1:
        frappe.throw(f"Insufficient disposable stock for concurrency validation: {before_concurrent}")
    frappe.db.commit()

    partial_order_reference = f"M3-{run_id}-CONCURRENT"
    partial_order_name = frappe.db.get_value(
        "Sales Order",
        {"custom_ch_client_ref": partial_order_reference},
        "name",
    )
    if partial_order_name:
        partial_order = frappe.get_doc("Sales Order", partial_order_name)
        partial_reservations = frappe.get_all(
            "Stock Reservation Entry",
            filters={
                "voucher_type": "Sales Order",
                "voucher_no": partial_order_name,
                "docstatus": 1,
            },
            fields=["warehouse", "reserved_qty"],
        )
        if (
            partial_order.docstatus != 1
            or partial_order.custom_ch_restaurant_status != "Awaiting Payment"
            or partial_order.custom_ch_payment_attempt
            or partial_order.custom_ch_stock_entry
            or partial_order.custom_ch_sales_invoice
            or len(partial_reservations) != 1
            or partial_reservations[0].warehouse != OPERATIONAL_WAREHOUSE
            or float(partial_reservations[0].reserved_qty) != 1
        ):
            frappe.throw("The partial concurrency order is outside the safe expiry-test resume state.")

    client_reference = f"M3-{run_id}-CONCURRENT-RETRY"
    payment_key = f"M3-{run_id}-CONCURRENT-RETRY-PAYMENT"
    existing_order = frappe.db.get_value(
        "Sales Order",
        {"custom_ch_client_ref": client_reference},
        "name",
    )
    if existing_order:
        existing_doc = frappe.get_doc("Sales Order", existing_order)
        reservations = frappe.get_all(
            "Stock Reservation Entry",
            filters={
                "voucher_type": "Sales Order",
                "voucher_no": existing_order,
                "docstatus": 1,
            },
            fields=["warehouse", "reserved_qty"],
        )
        if (
            existing_doc.docstatus != 1
            or existing_doc.custom_ch_restaurant_status
            not in ("Awaiting Payment", "Awaiting Kitchen")
            or existing_doc.custom_ch_stock_entry
            or existing_doc.custom_ch_sales_invoice
            or len(reservations) != 1
            or reservations[0].warehouse != OPERATIONAL_WAREHOUSE
            or float(reservations[0].reserved_qty) != 1
        ):
            frappe.throw("The existing concurrency-test order is outside the safe resume state.")
        if existing_doc.custom_ch_restaurant_status == "Awaiting Payment":
            if existing_doc.custom_ch_payment_attempt:
                frappe.throw("The unpaid concurrency-test order unexpectedly has a payment attempt.")
        else:
            attempt_name = frappe.db.get_value(
                "Payment Attempt",
                {"idempotency_key": payment_key},
                "name",
            )
            if not attempt_name or existing_doc.custom_ch_payment_attempt != attempt_name:
                frappe.throw("The paid concurrency-test order has an unexpected payment attempt.")

    create_results = _run_parallel_calls(
        frappe.local.site,
        [
            lambda: api.create_order(
                [{"item_code": item_code, "qty": 1}],
                "Take-out",
                client_reference,
            ),
            lambda: api.create_order(
                [{"item_code": item_code, "qty": 1}],
                "Take-out",
                client_reference,
            ),
        ],
    )
    frappe.db.commit()
    sales_order = create_results[0]["id"]
    if (
        any(result["id"] != sales_order for result in create_results)
        or frappe.db.count("Sales Order", {"custom_ch_client_ref": client_reference}) != 1
    ):
        frappe.throw(f"Concurrent duplicate order requests created inconsistent results: {create_results}")
    order = api.get_order(sales_order)
    payment_results = _run_parallel_calls(
        frappe.local.site,
        [
            lambda: api.record_payment(
                sales_order,
                PAYMENT_MODE,
                payment_key,
                cashier_user,
                cash_tendered=order["total"],
                cash_received_confirmed=True,
                reference_no=payment_key,
            ),
            lambda: api.record_payment(
                sales_order,
                PAYMENT_MODE,
                payment_key,
                cashier_user,
                cash_tendered=order["total"],
                cash_received_confirmed=True,
                reference_no=payment_key,
            ),
        ],
    )
    frappe.db.commit()
    payment_attempt = payment_results[0]["payment_attempt"]
    payment_entry = payment_results[0]["payment_entry"]
    if (
        any(
            result["payment_attempt"] != payment_attempt
            or result["payment_entry"] != payment_entry
            for result in payment_results
        )
        or frappe.db.count("Payment Attempt", {"idempotency_key": payment_key}) != 1
        or frappe.db.count("Payment Entry", {"reference_no": payment_key}) != 1
    ):
        frappe.throw(f"Concurrent payment retries created inconsistent results: {payment_results}")
    accept_results = _run_parallel_calls(
        frappe.local.site,
        [
            lambda: api.accept_order(sales_order, kitchen_user),
            lambda: api.accept_order(sales_order, kitchen_user),
        ],
    )
    frappe.db.commit()
    stock_entry = accept_results[0]["stock_entry"]
    invoice_name = accept_results[0]["sales_invoice"]
    ledger_rows = frappe.get_all(
        "Stock Ledger Entry",
        filters={
            "voucher_type": "Stock Entry",
            "voucher_no": stock_entry,
            "item_code": item_code,
        },
        fields=["actual_qty", "warehouse"],
    )
    invoice = frappe.get_doc("Sales Invoice", invoice_name)
    if (
        any(
            result["stock_entry"] != stock_entry
            or result["sales_invoice"] != invoice_name
            or result["status"] != "Preparing"
            for result in accept_results
        )
        or frappe.db.count(
            "Stock Entry",
            {"custom_ch_sales_order": sales_order, "docstatus": 1},
        )
        != 1
        or len(ledger_rows) != 1
        or float(ledger_rows[0].actual_qty) != -1
        or ledger_rows[0].warehouse != OPERATIONAL_WAREHOUSE
        or invoice.docstatus != 1
        or invoice.update_stock != 0
        or not api._invoice_has_reconciled_advance(invoice, sales_order)
    ):
        frappe.throw("Concurrent Kitchen acceptance did not produce exactly one issue and invoice.")
    if (
        _count_order_events(sales_order, "order_created") != 1
        or _count_order_events(sales_order, "payment_advance_confirmed") != 1
        or _count_order_events(sales_order, "kitchen_accepted") != 1
    ):
        frappe.throw("Concurrent order requests produced duplicate workflow events.")
    for task in frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": sales_order},
        fields=["name"],
    ):
        api.update_checklist(sales_order, task.name, 1, kitchen_user)
    api.mark_ready(sales_order, kitchen_user)
    api.complete_order(sales_order, cashier_user)
    frappe.db.commit()

    expiry_reference = partial_order_reference if partial_order_name else f"M3-{run_id}-EXPIRY-RACE"
    expiry_payment_key = f"M3-{run_id}-EXPIRY-PAYMENT"
    if partial_order_name:
        expiry_order = api.get_order(partial_order_name)
    else:
        expiry_order = api.create_order(
            [{"item_code": item_code, "qty": 1}],
            "Take-out",
            expiry_reference,
        )
        frappe.db.commit()
    expired_at = datetime.now(timezone.utc) - timedelta(seconds=2)
    frappe.db.set_value(
        "Sales Order",
        expiry_order["id"],
        {
            "custom_ch_expires_at_utc": api._to_utc_iso(expired_at),
            "custom_ch_expires_at": api._to_utc_naive(expired_at),
        },
        update_modified=False,
    )
    frappe.db.commit()
    before_expiry = _bin_snapshot(item_code)
    expiry_results = _run_parallel_calls(
        frappe.local.site,
        [
            lambda: _record_payment_if_expiry_won(
                expiry_order["id"],
                expiry_payment_key,
                cashier_user,
                expiry_order["total"],
            ),
            _run_expiry_worker,
        ],
    )
    frappe.db.commit()
    expired_order = frappe.get_doc("Sales Order", expiry_order["id"])
    after_expiry = _bin_snapshot(item_code)
    if (
        expired_order.docstatus != 2
        or expired_order.custom_ch_restaurant_status != "Expired"
        or _count_order_events(expiry_order["id"], "expired") != 1
        or frappe.db.count("Payment Attempt", {"idempotency_key": expiry_payment_key}) != 0
        or frappe.db.count("Payment Entry", {"reference_no": expiry_payment_key}) != 0
        or after_expiry["actual_qty"] != before_expiry["actual_qty"]
        or after_expiry["reserved_stock"] != before_expiry["reserved_stock"] - 1
        or frappe.get_all(
            "Stock Reservation Entry",
            filters={
                "voucher_type": "Sales Order",
                "voucher_no": expiry_order["id"],
                "docstatus": 1,
            },
            fields=["name"],
        )
    ):
        frappe.throw(
            f"Payment-expiry race failed to expire exactly once without payment or stock movement: "
            f"results={expiry_results}, before={before_expiry}, after={after_expiry}"
        )

    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "concurrent_create_same_order": True,
        "concurrent_payment_same_attempt_and_entry": True,
        "concurrent_acceptance_same_issue_and_invoice": True,
        "concurrent_stock_ledger_rows": [dict(row) for row in ledger_rows],
        "concurrent_order": sales_order,
        "concurrent_payment_attempt": payment_attempt,
        "concurrent_payment_entry": payment_entry,
        "concurrent_stock_entry": stock_entry,
        "concurrent_sales_invoice": invoice_name,
        "expiry_order": expiry_order["id"],
        "expiry_race_results": expiry_results,
        "expiry_race_released_reservation": True,
        "expiry_race_no_payment_or_stock_movement": True,
        "bin_before_expiry": before_expiry,
        "bin_after_expiry": after_expiry,
    }
    frappe.db.commit()
    print(frappe.as_json(report, indent=2))
    return report


def run_expiry_boundary_validation(run_id):
    _assert_isolated_site(run_id)
    fixture = prepare_isolated_validation_fixtures(run_id)
    item_code = TEST_ITEM_CODE
    cashier_user = fixture["cashier_user"]
    client_reference = f"M3-{run_id}-EXPIRY-BOUNDARY"
    payment_key = f"M3-{run_id}-EXPIRY-BOUNDARY-PAYMENT"
    order_name = frappe.db.get_value(
        "Sales Order",
        {"custom_ch_client_ref": client_reference},
        "name",
    )
    if order_name:
        order_doc = frappe.get_doc("Sales Order", order_name)
        if order_doc.docstatus == 2 and order_doc.custom_ch_restaurant_status == "Expired":
            if (
                frappe.db.count("Payment Attempt", {"idempotency_key": payment_key})
                or frappe.db.count("Payment Entry", {"reference_no": payment_key})
                or _count_order_events(order_name, "expired") != 1
            ):
                frappe.throw("The completed expiry-boundary order has inconsistent persisted evidence.")
            report = {
                "run_id": run_id,
                "site": frappe.local.site,
                "sales_order": order_name,
                "expired_once": True,
                "payment_created": False,
                "stock_moved": False,
                "resumed_existing_result": True,
            }
            print(frappe.as_json(report, indent=2))
            return report


        if (
            order_doc.docstatus != 1
            or order_doc.custom_ch_restaurant_status != "Awaiting Payment"
            or order_doc.custom_ch_payment_attempt
        ):
            frappe.throw("The existing expiry-boundary order is outside the safe resume state.")
    else:
        order = api.create_order(
            [{"item_code": item_code, "qty": 1}],
            "Take-out",
            client_reference,
        )
        frappe.db.commit()
        order_name = order["id"]

    order = api.get_order(order_name)
    deadline_iso = api._to_utc_iso(datetime.now(timezone.utc) + timedelta(seconds=2))
    deadline = datetime.fromisoformat(deadline_iso.replace("Z", "+00:00"))
    frappe.db.set_value(
        "Sales Order",
        order_name,
        {
            "custom_ch_expires_at_utc": deadline_iso,
            "custom_ch_expires_at": api._to_utc_naive(deadline),
        },
        update_modified=False,
    )
    frappe.db.commit()
    before_expiry = _bin_snapshot(item_code)
    results = _run_parallel_calls(
        frappe.local.site,
        [
            lambda: _run_at_deadline(
                deadline,
                lambda: _record_payment_if_expiry_won(
                    order_name,
                    payment_key,
                    cashier_user,
                    order["total"],
                ),
            ),
            lambda: _run_at_deadline(deadline, _run_expiry_worker),
        ],
    )
    frappe.db.commit()
    order_doc = frappe.get_doc("Sales Order", order_name)
    after_expiry = _bin_snapshot(item_code)
    if (
        order_doc.docstatus != 2
        or order_doc.custom_ch_restaurant_status != "Expired"
        or _count_order_events(order_name, "expired") != 1
        or frappe.db.count("Payment Attempt", {"idempotency_key": payment_key}) != 0
        or frappe.db.count("Payment Entry", {"reference_no": payment_key}) != 0
        or after_expiry["actual_qty"] != before_expiry["actual_qty"]
        or after_expiry["reserved_stock"] != before_expiry["reserved_stock"] - 1
        or frappe.get_all(
            "Stock Reservation Entry",
            filters={
                "voucher_type": "Sales Order",
                "voucher_no": order_name,
                "docstatus": 1,
            },
            fields=["name"],
        )
    ):
        frappe.throw(
            f"Expiry-boundary race failed to expire once without payment or stock movement: "
            f"results={results}, before={before_expiry}, after={after_expiry}"
        )

    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "sales_order": order_name,
        "expiry_deadline_utc": deadline_iso,
        "concurrent_results": results,
        "expired_once": True,
        "payment_created": False,
        "reservation_released": True,
        "stock_moved": False,
        "bin_before_expiry": before_expiry,
        "bin_after_expiry": after_expiry,
    }
    frappe.db.commit()
    print(frappe.as_json(report, indent=2))
    return report


def run_acceptance_failure_recovery(run_id):
    from unittest.mock import patch

    _assert_isolated_site(run_id)
    fixture = prepare_isolated_validation_fixtures(run_id)
    item_code = TEST_ITEM_CODE
    kitchen_user = fixture["kitchen_user"]
    cashier_user = fixture["cashier_user"]
    client_reference = f"M3-{run_id}-FAILURE-RECOVERY"
    payment_key = f"M3-{run_id}-FAILURE-PAYMENT"
    before_order = _bin_snapshot(item_code)
    if before_order["available_qty"] < 1:
        frappe.throw(f"Insufficient disposable stock for failure recovery: {before_order}")
    existing_order_name = frappe.db.get_value(
        "Sales Order",
        {"custom_ch_client_ref": client_reference},
        "name",
    )
    if existing_order_name:
        existing_doc = frappe.get_doc("Sales Order", existing_order_name)
        if (
            existing_doc.docstatus != 1
            or existing_doc.custom_ch_restaurant_status
            not in ("Awaiting Payment", "Awaiting Kitchen")
            or existing_doc.custom_ch_stock_entry
            or existing_doc.custom_ch_sales_invoice
        ):
            frappe.throw("The existing failure-recovery order is outside the safe resume state.")
        order = api.get_order(existing_order_name)
    else:
        order = api.create_order(
            [{"item_code": item_code, "qty": 1}],
            "Take-out",
            client_reference,
        )
        frappe.db.commit()
    payment = api.record_payment(
        order["id"],
        PAYMENT_MODE,
        payment_key,
        cashier_user,
        cash_tendered=order["total"],
        cash_received_confirmed=True,
        reference_no=payment_key,
    )
    frappe.db.commit()
    before_failure = _bin_snapshot(item_code)

    failure_observed = False
    try:
        with patch.object(
            api,
            "make_sales_invoice",
            side_effect=RuntimeError("M3 injected invoice-creation failure"),
        ):
            try:
                api.accept_order(order["id"], kitchen_user)
            except RuntimeError as error:
                if str(error) != "M3 injected invoice-creation failure":
                    raise
                failure_observed = True
            else:
                frappe.throw("The injected invoice-creation failure was not observed.")
    finally:
        frappe.db.rollback()

    after_failure = _bin_snapshot(item_code)
    order_after_failure = frappe.get_doc("Sales Order", order["id"])
    active_reservations = frappe.get_all(
        "Stock Reservation Entry",
        filters={
            "voucher_type": "Sales Order",
            "voucher_no": order["id"],
            "docstatus": 1,
        },
        fields=["name", "reserved_qty", "warehouse"],
    )
    if (
        not failure_observed
        or order_after_failure.custom_ch_restaurant_status != "Awaiting Kitchen"
        or order_after_failure.custom_ch_stock_entry
        or order_after_failure.custom_ch_sales_invoice
        or after_failure != before_failure
        or len(active_reservations) != 1
        or float(active_reservations[0].reserved_qty) != 1
        or active_reservations[0].warehouse != OPERATIONAL_WAREHOUSE
        or frappe.db.count(
            "Stock Entry",
            {"custom_ch_sales_order": order["id"], "docstatus": 1},
        )
        or frappe.db.get_value(
            "Payment Attempt",
            payment["payment_attempt"],
            "sales_invoice",
        )
        or _count_order_events(order["id"], "kitchen_accepted")
    ):
        frappe.throw("The failed Kitchen acceptance left partial stock or accounting state.")

    accepted = api.accept_order(order["id"], kitchen_user)
    frappe.db.commit()
    stock_entry = accepted["stock_entry"]
    invoice = frappe.get_doc("Sales Invoice", accepted["sales_invoice"])
    after_retry = _bin_snapshot(item_code)
    if (
        accepted["status"] != "Preparing"
        or after_retry["actual_qty"] != before_failure["actual_qty"] - 1
        or after_retry["reserved_stock"] != before_failure["reserved_stock"] - 1
        or frappe.db.count(
            "Stock Entry",
            {"custom_ch_sales_order": order["id"], "docstatus": 1},
        )
        != 1
        or frappe.db.count(
            "Sales Invoice",
            {"name": invoice.name, "docstatus": 1},
        )
        != 1
        or invoice.update_stock != 0
        or not api._invoice_has_reconciled_advance(invoice, order["id"])
        or _count_order_events(order["id"], "kitchen_accepted") != 1
    ):
        frappe.throw("The retry after rolled-back acceptance did not succeed exactly once.")

    for task in frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": order["id"]},
        fields=["name"],
    ):
        api.update_checklist(order["id"], task.name, 1, kitchen_user)
    api.mark_ready(order["id"], kitchen_user)
    api.complete_order(order["id"], cashier_user)
    frappe.db.commit()

    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "sales_order": order["id"],
        "payment_attempt": payment["payment_attempt"],
        "injected_failure_observed": failure_observed,
        "failed_acceptance_rolled_back_without_stock_movement": after_failure == before_failure,
        "reservation_preserved_for_retry": len(active_reservations) == 1,
        "retry_created_one_stock_entry": stock_entry,
        "retry_created_one_sales_invoice": invoice.name,
        "final_status": "Completed",
        "stock_before_failure": before_failure,
        "stock_after_failure": after_failure,
        "stock_after_retry": after_retry,
    }
    frappe.db.commit()
    print(frappe.as_json(report, indent=2))
    return report


def _run_parallel_calls(site, calls):
    barrier = Barrier(len(calls))

    def invoke(call):
        frappe.init(site=site)
        frappe.connect()
        frappe.set_user("Administrator")
        try:
            barrier.wait(timeout=30)
            result = call()
            frappe.db.commit()
            return result
        except Exception:
            frappe.db.rollback()
            raise
        finally:
            frappe.destroy()

    with ThreadPoolExecutor(max_workers=len(calls)) as executor:
        futures = [executor.submit(invoke, call) for call in calls]
        return [future.result(timeout=90) for future in futures]


def _record_payment_if_expiry_won(sales_order, idempotency_key, actor_user, amount):
    try:
        return api.record_payment(
            sales_order,
            PAYMENT_MODE,
            idempotency_key,
            actor_user,
            cash_tendered=amount,
            cash_received_confirmed=True,
            reference_no=idempotency_key,
        )
    except frappe.ValidationError as error:
        if str(error).strip() not in {
            "This order is not awaiting payment.",
            "The order changed while payment was being submitted; check its current status before retrying.",
        }:
            raise
        return {"status": "Payment lost the expiry race"}


def _run_expiry_worker():
    api.expire_unpaid_orders()
    return {"status": "Expiry worker completed"}


def _run_at_deadline(deadline, call):
    delay = (deadline - datetime.now(timezone.utc)).total_seconds()
    if delay > 0:
        sleep(delay)
    return call()


def _count_order_events(sales_order, event_name):
    comments = frappe.get_all(
        "Comment",
        filters={"reference_doctype": "Sales Order", "reference_name": sales_order},
        fields=["content"],
    )
    count = 0
    for comment in comments:
        content = str(comment.content or "").lstrip()
        if not content.startswith("{"):
            continue
        event = frappe.parse_json(content)
        if isinstance(event, dict) and event.get("event") == event_name:
            count += 1
    return count


def _assert_isolated_site(run_id):
    if not re.fullmatch(r"[a-f0-9]{10}", str(run_id or "")):
        frappe.throw("A ten-character isolated validation run id is required.")
    if frappe.local.site != f"m3-{run_id}.local":
        frappe.throw("Refusing to create validation fixtures outside the matching m3 site.")
    if frappe.conf.get("db_host") != "db":
        frappe.throw("Refusing to create validation fixtures without the project-local database host.")
    if frappe.conf.get("db_name") not in (frappe.db.sql("SELECT DATABASE()")[0][0],):
        frappe.throw("The Frappe site database does not match the active connection.")
    if frappe.conf.get("crispy_haven_validation_run_id") != run_id:
        frappe.throw("The isolated validation run id is not enabled in site configuration.")
    if frappe.session.user != "Administrator":
        frappe.throw("The isolated-site setup requires an Administrator session.")


def _ensure_actor(run_id, purpose, role):
    email = f"m3-{purpose}-{run_id}@example.local"
    if frappe.db.exists("User", email):
        user = frappe.get_doc("User", email)
        if user.enabled != 1 or role not in frappe.get_roles(email):
            frappe.throw(f"The existing validation actor {email} conflicts with the required role.")
        return email
    user = frappe.get_doc(
        {
            "doctype": "User",
            "email": email,
            "first_name": f"M3 {purpose.title()} {run_id}",
            "user_type": "System User",
            "enabled": 1,
            "send_welcome_email": 0,
            "roles": [{"role": role}],
        }
    ).insert()
    return user.name


def _bin_snapshot(item_code):
    row = frappe.db.get_value(
        "Bin",
        {"item_code": item_code, "warehouse": OPERATIONAL_WAREHOUSE},
        ["actual_qty", "reserved_stock"],
        as_dict=True,
    )
    if not row:
        frappe.throw(f"No Bin exists for {item_code} in {OPERATIONAL_WAREHOUSE}.")
    actual_qty = float(row.actual_qty or 0)
    reserved_stock = float(row.reserved_stock or 0)
    return {
        "actual_qty": actual_qty,
        "reserved_stock": reserved_stock,
        "available_qty": actual_qty - reserved_stock,
    }


def _expiry_delta_seconds(order):
    created_at = datetime.fromisoformat(order["created_at"].replace("Z", "+00:00"))
    expires_at = datetime.fromisoformat(order["expires_at_utc"].replace("Z", "+00:00"))
    return int((expires_at - created_at).total_seconds())


def run_maya_simulation_validation(run_id):
    _assert_isolated_site(run_id)
    cashier_user = _ensure_actor(run_id, "cashier", CASHIER_USER_ROLE)
    kitchen_user = _ensure_actor(run_id, "kitchen", KITCHEN_USER_ROLE)
    order_reference = f"M3-{run_id}-MAYA-NOADVANCE"
    expired_reference = f"M3-{run_id}-MAYA-NOADVANCE-EXPIRED"
    payment_key = f"M3-{run_id}-MAYA-NOADVANCE-PAYMENT"
    expired_payment_key = f"M3-{run_id}-MAYA-NOADVANCE-LATE"

    existing_order_name = frappe.db.get_value(
        "Sales Order", {"custom_ch_client_ref": order_reference}, "name"
    )
    existing_expired_name = frappe.db.get_value(
        "Sales Order", {"custom_ch_client_ref": expired_reference}, "name"
    )
    if existing_expired_name:
        frappe.throw("Maya expiry validation record already exists; refusing duplicate fixtures.")

    starting_bin = _bin_snapshot(TEST_ITEM_CODE)
    if starting_bin["available_qty"] < 2:
        frappe.throw("The isolated warehouse lacks the available stock required for Maya validation.")

    if existing_order_name:
        existing_order = frappe.get_doc("Sales Order", existing_order_name)
        if (
            existing_order.docstatus != 1
            or existing_order.custom_ch_restaurant_status != "Awaiting Payment"
            or existing_order.custom_ch_payment_attempt
            or existing_order.custom_ch_stock_entry
            or existing_order.custom_ch_sales_invoice
            or len(existing_order.items) != 1
            or existing_order.items[0].item_code != TEST_ITEM_CODE
            or float(existing_order.items[0].qty) != 1
        ):
            frappe.throw("The existing Maya test order is not in the safe resume state.")
        api._assert_full_reservation(existing_order)
        order = api._serialize_order(existing_order)
        sales_order = existing_order.name
    else:
        order = api.create_order(
            [{"item_code": TEST_ITEM_CODE, "qty": 1}],
            "Take-out",
            order_reference,
        )
        sales_order = order["id"]
        frappe.db.commit()

    with patch.dict(
        frappe.conf,
        {"crispy_haven_demo_mode": False, "crispy_haven_demo_environment": "production"},
    ):
        _expect_validation_error(
            lambda: api.record_payment(
                sales_order, "Maya QR", payment_key, cashier_user
            ),
            "Maya QR simulation is available only in an explicitly isolated demo environment.",
        )
    frappe.db.rollback()

    with patch.dict(
        frappe.conf,
        {"crispy_haven_demo_mode": True, "crispy_haven_demo_environment": "isolated"},
    ):
        payment = api.record_payment(sales_order, "Maya QR", payment_key, cashier_user)
        duplicate = api.record_payment(sales_order, "Maya QR", payment_key, cashier_user)
        if (
            duplicate.get("payment_attempt") != payment.get("payment_attempt")
            or duplicate.get("payment_status") != "Simulated"
            or payment.get("payment_status") != "Simulated"
            or not payment.get("simulated")
            or payment.get("financial_settlement")
            or payment.get("payment_entry")
        ):
            frappe.throw("A duplicate Maya request was not idempotent and simulation-only.")

        _expect_validation_error(
            lambda: api.record_payment(
                sales_order, "Maya QR Result: Failed", payment_key, cashier_user
            ),
            "Unsupported payment method.",
        )
        _expect_validation_error(
            lambda: api.record_payment(sales_order, "Cash", payment_key, cashier_user),
            "The payment idempotency key was already used for a different request.",
        )

    attempt_name = frappe.db.get_value(
        "Payment Attempt", {"idempotency_key": payment_key}, "name"
    )
    if not attempt_name:
        frappe.throw("The Maya simulation did not persist its Payment Attempt.")
    attempt = frappe.get_doc("Payment Attempt", attempt_name)
    if (
        not attempt_name
        or attempt.sales_order != sales_order
        or attempt.status != "Simulated"
        or not attempt.is_simulated
        or attempt.payment_entry
        or frappe.db.count("Payment Attempt", {"sales_order": sales_order}) != 1
        or frappe.db.count(
            "Payment Entry Reference",
            {"reference_doctype": "Sales Order", "reference_name": sales_order},
        )
    ):
        frappe.throw("Maya QR did not persist as one simulation-only payment attempt.")
    frappe.db.commit()

    bin_before_release = _bin_snapshot(TEST_ITEM_CODE)
    with patch.dict(
        frappe.conf,
        {"crispy_haven_demo_mode": False, "crispy_haven_demo_environment": "production"},
    ):
        _expect_validation_error(
            lambda: api.accept_order(sales_order, kitchen_user),
            "A simulated payment cannot release an order outside an isolated demo environment.",
        )
    frappe.db.rollback()
    gated_order = frappe.get_doc("Sales Order", sales_order)
    if (
        gated_order.custom_ch_restaurant_status != "Awaiting Kitchen"
        or gated_order.custom_ch_stock_entry
        or gated_order.custom_ch_sales_invoice
        or _bin_snapshot(TEST_ITEM_CODE) != bin_before_release
    ):
        frappe.throw("A non-demo Kitchen release changed the simulated order or inventory.")

    with patch.dict(
        frappe.conf,
        {"crispy_haven_demo_mode": True, "crispy_haven_demo_environment": "isolated"},
    ):
        api.accept_order(sales_order, kitchen_user)
    frappe.db.commit()

    for task in frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": sales_order},
        fields=["name"],
    ):
        api.update_checklist(sales_order, task.name, 1, kitchen_user)
    api.mark_ready(sales_order, kitchen_user)
    frappe.db.commit()
    _expect_validation_error(
        lambda: api.complete_order(sales_order, cashier_user),
        "A verified ERPNext advance allocated to the Sales Invoice is required before handover.",
    )
    frappe.db.rollback()

    order_doc = frappe.get_doc("Sales Order", sales_order)
    invoice = frappe.get_doc("Sales Invoice", order_doc.custom_ch_sales_invoice)
    issue = frappe.get_doc("Stock Entry", order_doc.custom_ch_stock_entry)
    ledger = frappe.get_all(
        "Stock Ledger Entry",
        filters={"voucher_type": "Stock Entry", "voucher_no": issue.name},
        fields=["item_code", "warehouse", "actual_qty"],
    )
    if (
        order_doc.custom_ch_restaurant_status != "Ready"
        or order_doc.docstatus != 1
        or not order_doc.custom_ch_demo_payment
        or invoice.docstatus != 1
        or invoice.update_stock
        or float(invoice.outstanding_amount) != float(invoice.grand_total)
        or sum(float(row.actual_qty) for row in ledger) != -1
        or _count_order_events(sales_order, "maya_simulated") != 1
        or frappe.db.count(
            "Payment Entry Reference",
            {"reference_doctype": "Sales Order", "reference_name": sales_order},
        )
    ):
        frappe.throw("Maya simulation acceptance or Cashier-handover restriction did not hold.")

    bin_after_acceptance = _bin_snapshot(TEST_ITEM_CODE)
    expired_order = api.create_order(
        [{"item_code": TEST_ITEM_CODE, "qty": 1}],
        "Take-out",
        expired_reference,
    )
    expired_sales_order = expired_order["id"]
    frappe.db.commit()
    past = datetime.now(timezone.utc) - timedelta(seconds=1)
    frappe.db.set_value(
        "Sales Order",
        expired_sales_order,
        {
            "custom_ch_expires_at_utc": api._to_utc_iso(past),
            "custom_ch_expires_at": api._to_utc_naive(past),
        },
        update_modified=False,
    )
    frappe.db.commit()

    with patch.dict(
        frappe.conf,
        {"crispy_haven_demo_mode": True, "crispy_haven_demo_environment": "isolated"},
    ):
        late_result = api.record_payment(
            expired_sales_order,
            "Maya QR",
            expired_payment_key,
            cashier_user,
        )
    frappe.db.commit()
    expired_doc = frappe.get_doc("Sales Order", expired_sales_order)
    if (
        late_result.get("status") != "Expired"
        or expired_doc.docstatus != 2
        or expired_doc.custom_ch_restaurant_status != "Expired"
        or frappe.db.count("Payment Attempt", {"sales_order": expired_sales_order})
        or _count_order_events(expired_sales_order, "expired") != 1
        or _bin_snapshot(TEST_ITEM_CODE) != bin_after_acceptance
    ):
        frappe.throw("A late Maya simulation revived an expired order or changed stock.")

    report = {
        "site": frappe.local.site,
        "database": frappe.conf.get("db_name"),
        "sales_order": sales_order,
        "payment_attempt": attempt_name,
        "duplicate_request_reused_attempt": True,
        "unsupported_and_mismatched_results_rejected": True,
        "payment_entry_created": False,
        "kitchen_issue": issue.name,
        "stock_ledger_rows": [dict(row) for row in ledger],
        "invoice": invoice.name,
        "invoice_update_stock": invoice.update_stock,
        "cashier_handover_blocked": True,
        "expired_sales_order": expired_sales_order,
        "late_payment_status": late_result["status"],
        "bin_before": starting_bin,
        "bin_after_acceptance": bin_after_acceptance,
        "bin_after_late_payment": _bin_snapshot(TEST_ITEM_CODE),
    }
    print(frappe.as_json(report, indent=2))
    return report


def run_paid_modification_validation(run_id, case_id="MODIFY"):
    _assert_isolated_site(run_id)
    if not re.fullmatch(r"[A-Z0-9-]{1,32}", str(case_id or "")):
        frappe.throw("A short uppercase paid-modification case id is required.")
    cashier_user = _ensure_actor(run_id, "cashier", CASHIER_USER_ROLE)
    kitchen_user = _ensure_actor(run_id, "kitchen", KITCHEN_USER_ROLE)
    client_reference = f"M3-{run_id}-{case_id}"
    payment_key = f"{client_reference}-PAYMENT"
    original_items = sorted([(TEST_ITEM_CODE, 1.0), ("Consulting", 1.0)])
    target_items = [{"item_code": TEST_ITEM_CODE, "qty": 2}]
    target_item_signature = sorted([(TEST_ITEM_CODE, 2.0)])
    existing_sales_order = frappe.db.get_value(
        "Sales Order",
        {"custom_ch_client_ref": client_reference},
        "name",
    )

    company = frappe.get_doc("Company", api.COMPANY)
    item_prices = frappe.get_all(
        "Item Price",
        filters={
            "item_code": ["in", [TEST_ITEM_CODE, "Consulting"]],
            "price_list": PRICE_LIST,
            "selling": 1,
        },
        fields=["item_code", "price_list_rate", "currency"],
    )
    prices = {row.item_code: row for row in item_prices}
    if (
        company.default_currency != "PHP"
        or set(prices) != {TEST_ITEM_CODE, "Consulting"}
        or prices[TEST_ITEM_CODE].currency != "PHP"
        or prices["Consulting"].currency != "PHP"
        or prices[TEST_ITEM_CODE].price_list_rate != prices["Consulting"].price_list_rate
    ):
        frappe.throw("Paid-modification fixtures do not have verified equal PHP prices.")
    if not existing_sales_order and _bin_snapshot(TEST_ITEM_CODE)["available_qty"] < 2:
        frappe.throw("The isolated warehouse lacks stock for the modification validation.")

    if existing_sales_order:
        sales_order = existing_sales_order
        order_doc = frappe.get_doc("Sales Order", sales_order)
        expected_total = float(order_doc.grand_total)
        current_items = sorted((row.item_code, float(row.qty)) for row in order_doc.items)
        already_modified = current_items == target_item_signature
        if (
            order_doc.docstatus != 1
            or order_doc.custom_ch_restaurant_status != "Awaiting Kitchen"
            or order_doc.custom_ch_sales_invoice
            or frappe.db.count("Stock Entry", {"custom_ch_sales_order": sales_order})
            or current_items not in (original_items, target_item_signature)
            or _count_order_events(sales_order, "modified") != int(already_modified)
        ):
            frappe.throw("Existing paid-modification fixture is not in its original paid state.")
        attempts = frappe.get_all(
            "Payment Attempt",
            filters={"sales_order": sales_order},
            fields=["name", "payment_entry", "status", "amount"],
        )
        attempt_amount = (
            frappe.db.get_value("Payment Attempt", attempts[0].name, "amount")
            if attempts
            else None
        )
        reservations = frappe.get_all(
            "Stock Reservation Entry",
            filters={
                "voucher_type": "Sales Order",
                "voucher_no": sales_order,
                "docstatus": 1,
            },
            fields=["warehouse", "reserved_qty"],
        )
        if (
            len(attempts) != 1
            or attempts[0].name != order_doc.custom_ch_payment_attempt
            or attempts[0].status != "Confirmed"
            or attempt_amount is None
            or float(attempt_amount) != expected_total
            or not attempts[0].payment_entry
            or len(reservations) != 1
            or reservations[0].warehouse != api.WAREHOUSE
            or float(reservations[0].reserved_qty) != (2 if already_modified else 1)
        ):
            frappe.throw("Existing paid-modification fixture has unexpected payment or reservation state.")
        payment_entry = frappe.get_doc("Payment Entry", attempts[0].payment_entry)
        if (
            payment_entry.docstatus != 1
            or payment_entry.reference_no != payment_key
            or float(payment_entry.paid_amount) != expected_total
        ):
            frappe.throw("Existing paid-modification fixture does not have its expected submitted payment.")
        payment = {
            "payment_attempt": attempts[0].name,
            "payment_entry": attempts[0].payment_entry,
        }
    else:
        order = api.create_order(
            [
                {"item_code": TEST_ITEM_CODE, "qty": 1},
                {"item_code": "Consulting", "qty": 1},
            ],
            "Take-out",
            client_reference,
        )
        sales_order = order["id"]
        expected_total = float(order["total"])
        frappe.db.commit()

        payment = api.record_payment(
            sales_order,
            PAYMENT_MODE,
            payment_key,
            cashier_user,
            cash_tendered=expected_total,
            cash_received_confirmed=True,
            reference_no=payment_key,
        )
        frappe.db.commit()

    if expected_total != 2 * float(prices[TEST_ITEM_CODE].price_list_rate):
        frappe.throw("The modification test order total does not match the two verified item prices.")

    before_failed_change = _paid_modification_snapshot(sales_order)
    _expect_validation_error(
        lambda: api.modify_order(
            sales_order,
            [{"item_code": TEST_ITEM_CODE, "qty": 1}],
            cashier_user,
        ),
        "Paid orders may only be modified when the payable total remains unchanged.",
    )
    frappe.db.rollback()
    if _paid_modification_snapshot(sales_order) != before_failed_change:
        frappe.throw("A rejected total-changing modification altered ERPNext records or reservations.")

    results = _run_parallel_calls(
        frappe.local.site,
        [
            lambda: api.modify_order(sales_order, target_items, cashier_user),
            lambda: api.modify_order(sales_order, target_items, cashier_user),
        ],
    )
    frappe.db.commit()
    order_doc = frappe.get_doc("Sales Order", sales_order)
    active_reservations = frappe.get_all(
        "Stock Reservation Entry",
        filters={
            "voucher_type": "Sales Order",
            "voucher_no": sales_order,
            "docstatus": 1,
        },
        fields=["name", "warehouse", "reserved_qty"],
    )
    attempts = frappe.get_all(
        "Payment Attempt",
        filters={"sales_order": sales_order},
        fields=["name", "payment_entry", "status", "amount"],
    )
    if (
        len(results) != 2
        or order_doc.custom_ch_restaurant_status != "Awaiting Kitchen"
        or float(order_doc.grand_total) != expected_total
        or len(order_doc.items) != 1
        or order_doc.items[0].item_code != TEST_ITEM_CODE
        or float(order_doc.items[0].qty) != 2
        or len(active_reservations) != 1
        or active_reservations[0].warehouse != api.WAREHOUSE
        or float(active_reservations[0].reserved_qty) != 2
        or len(attempts) != 1
        or attempts[0].name != payment["payment_attempt"]
        or frappe.db.count("Stock Entry", {"custom_ch_sales_order": sales_order})
        or order_doc.custom_ch_sales_invoice
        or _count_order_events(sales_order, "modified") != 1
    ):
        frappe.throw("Duplicate modification requests did not preserve one payment and one reservation.")
    frappe.db.commit()

    before_acceptance_failure = _paid_modification_snapshot(sales_order)
    try:
        with patch.object(
            api,
            "_prepare_sales_invoice",
            side_effect=frappe.ValidationError("Injected invoice creation failure."),
        ):
            api.accept_order(sales_order, kitchen_user)
    except frappe.ValidationError as error:
        if "Injected invoice creation failure." not in str(error):
            raise
    else:
        frappe.throw("The injected invoice-creation failure did not interrupt acceptance.")
    frappe.db.rollback()
    if _paid_modification_snapshot(sales_order) != before_acceptance_failure:
        frappe.throw("Acceptance failure did not roll back stock issue and reservation release.")

    acceptance = api.accept_order(sales_order, kitchen_user)
    frappe.db.commit()
    order_doc = frappe.get_doc("Sales Order", sales_order)
    accepted_issue = order_doc.custom_ch_stock_entry
    accepted_invoice = order_doc.custom_ch_sales_invoice
    _expect_validation_error(
        lambda: api.modify_order(sales_order, target_items, cashier_user),
        "An order cannot be modified after Kitchen acceptance.",
    )
    frappe.db.rollback()
    order_doc.reload()
    if (
        order_doc.custom_ch_restaurant_status != "Preparing"
        or order_doc.custom_ch_stock_entry != accepted_issue
        or order_doc.custom_ch_sales_invoice != accepted_invoice
    ):
        frappe.throw("A post-acceptance modification changed the submitted order.")

    for task in frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": sales_order},
        fields=["name"],
    ):
        api.update_checklist(sales_order, task.name, 1, kitchen_user)
    api.mark_ready(sales_order, kitchen_user)
    api.complete_order(sales_order, cashier_user)
    frappe.db.commit()

    final_order = frappe.get_doc("Sales Order", sales_order)
    invoice = frappe.get_doc("Sales Invoice", accepted_invoice)
    issue = frappe.get_doc("Stock Entry", accepted_issue)
    ledger = frappe.get_all(
        "Stock Ledger Entry",
        filters={"voucher_type": "Stock Entry", "voucher_no": issue.name},
        fields=["item_code", "warehouse", "actual_qty"],
    )
    final_attempts = frappe.get_all(
        "Payment Attempt",
        filters={"sales_order": sales_order},
        fields=["name", "payment_entry", "status"],
    )
    if (
        final_order.custom_ch_restaurant_status != "Completed"
        or len(final_attempts) != 1
        or final_attempts[0].payment_entry != payment["payment_entry"]
        or invoice.docstatus != 1
        or invoice.update_stock
        or float(invoice.outstanding_amount) != 0
        or not api._invoice_has_reconciled_advance(invoice, sales_order)
        or len(ledger) != 1
        or float(ledger[0].actual_qty) != -2
        or frappe.db.count("Stock Entry", {"custom_ch_sales_order": sales_order}) != 1
    ):
        frappe.throw("Modified paid order did not complete with exactly one reconciled payment and stock issue.")

    report = {
        "site": frappe.local.site,
        "database": frappe.conf.get("db_name"),
        "sales_order": sales_order,
        "payment_attempt": final_attempts[0].name,
        "payment_entry": final_attempts[0].payment_entry,
        "payable_total_preserved": expected_total,
        "rejected_total_change_had_no_side_effects": True,
        "concurrent_duplicate_modifications": len(results),
        "modified_events": _count_order_events(sales_order, "modified"),
        "reservation_rows_after_modification": [dict(row) for row in active_reservations],
        "post_acceptance_modification_rejected": True,
        "material_issue": issue.name,
        "stock_ledger_rows": [dict(row) for row in ledger],
        "invoice": invoice.name,
        "invoice_update_stock": invoice.update_stock,
        "invoice_outstanding": invoice.outstanding_amount,
        "final_status": final_order.custom_ch_restaurant_status,
    }
    print(frappe.as_json(report, indent=2))
    return report


def _paid_modification_snapshot(sales_order):
    order = frappe.get_doc("Sales Order", sales_order)
    attempts = []
    for row in frappe.get_all(
        "Payment Attempt",
        filters={"sales_order": sales_order},
        fields=["name", "payment_entry", "status"],
        order_by="name",
    ):
        amount = frappe.db.get_value("Payment Attempt", row.name, "amount")
        attempts.append(
            (row.name, row.payment_entry, row.status, None if amount is None else float(amount))
        )
    return {
        "status": order.custom_ch_restaurant_status,
        "docstatus": order.docstatus,
        "total": float(order.grand_total),
        "items": [(row.item_code, float(row.qty), float(row.rate)) for row in order.items],
        "sales_invoice": order.custom_ch_sales_invoice,
        "reservations": [
            (row.name, row.warehouse, float(row.reserved_qty))
            for row in frappe.get_all(
                "Stock Reservation Entry",
                filters={
                    "voucher_type": "Sales Order",
                    "voucher_no": sales_order,
                    "docstatus": 1,
                },
                fields=["name", "warehouse", "reserved_qty"],
                order_by="name",
            )
        ],
        "attempts": attempts,
        "payment_references": frappe.db.count(
            "Payment Entry Reference",
            {"reference_doctype": "Sales Order", "reference_name": sales_order},
        ),
        "stock_entries": frappe.db.count("Stock Entry", {"custom_ch_sales_order": sales_order}),
        "bin": _bin_snapshot(TEST_ITEM_CODE),
    }


def _expect_validation_error(call, expected_message):
    try:
        call()
    except frappe.ValidationError as error:
        if expected_message not in str(error):
            raise
        return str(error)
    frappe.throw(f"Expected validation rejection: {expected_message}")


def run_m5_stock_validation(run_id):
    _assert_isolated_site(run_id)
    original_methods = _bind_validation_api_calls_to_actor_sessions()
    try:
        acceptance = run_persistent_acceptance(run_id)
        expiry = run_expiry_boundary_validation(run_id)
    finally:
        for method_name, original in original_methods.items():
            setattr(api, method_name, original)
    report = {
        "run_id": run_id,
        "site": frappe.local.site,
        "synthetic_stock_seeded_only_in_disposable_site": True,
        "acceptance": acceptance,
        "expiry_boundary": expiry,
    }
    print(frappe.as_json(report, indent=2))
    return report


def _bind_validation_api_calls_to_actor_sessions():
    originals = {}
    for method_name in dir(api):
        method = getattr(api, method_name)
        if not callable(method) or getattr(method, "__module__", None) != api.__name__:
            continue
        signature = inspect.signature(method)
        if "actor_user" not in signature.parameters:
            continue
        originals[method_name] = method

        @wraps(method)
        def invoke(*args, __method=method, __signature=signature, **kwargs):
            actor_user = __signature.bind_partial(*args, **kwargs).arguments.get("actor_user")
            if not actor_user:
                return __method(*args, **kwargs)
            previous_user = frappe.session.user
            frappe.set_user(actor_user)
            try:
                return __method(*args, **kwargs)
            finally:
                frappe.set_user(previous_user)

        setattr(api, method_name, invoke)
    return originals
