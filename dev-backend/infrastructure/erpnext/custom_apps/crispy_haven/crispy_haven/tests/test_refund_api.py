from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven.api import (
    _customer_payment_status,
    _refund_request_fingerprint,
    _verify_full_refund_invoice,
    _verify_refund_payment_entry,
    refund_order,
)


class TestFullRefundValidation(TestCase):
    def test_refunded_status_loads_payment_method_for_refund_verification(self):
        order = frappe._dict({
            "name": "SO-REFUNDED-001",
            "custom_ch_payment_attempt": "ATTEMPT-REFUNDED-001",
            "custom_ch_sales_invoice": "SINV-REFUNDED-001",
        })
        attempt = frappe._dict({
            "name": "ATTEMPT-REFUNDED-001",
            "status": "Confirmed",
            "is_simulated": 0,
            "payment_method": "Cash",
        })
        invoice = frappe._dict({
            "name": "SINV-REFUNDED-001",
            "docstatus": 1,
            "outstanding_amount": 0,
            "precision": Mock(return_value=2),
        })
        credit_note = frappe._dict({
            "name": "SINV-RETURN-001",
            "custom_ch_refund_operation_key": "refund-operation",
            "outstanding_amount": 0,
            "precision": Mock(return_value=2),
        })
        refund_row = frappe._dict({
            "name": credit_note.name,
            "docstatus": 1,
            "custom_ch_refund_operation_key": credit_note.custom_ch_refund_operation_key,
        })

        with (
            patch("crispy_haven.api.frappe.db.get_value", return_value=attempt) as get_attempt,
            patch("crispy_haven.api.frappe.get_doc", side_effect=[invoice, credit_note]),
            patch("crispy_haven.api.frappe.get_all", return_value=[refund_row]),
            patch("crispy_haven.api._invoice_has_reconciled_advance", return_value=True),
            patch("crispy_haven.api._verify_full_refund_invoice", return_value=None),
            patch("crispy_haven.api._find_payment_entry_for_operation", return_value=Mock()),
            patch("crispy_haven.api._get_payment_account", return_value="Cash - CH") as get_payment_account,
            patch("crispy_haven.api._verify_refund_payment_entry", return_value=None),
        ):
            status = _customer_payment_status(order)

        self.assertEqual(status, "REFUNDED")
        get_attempt.assert_called_once_with(
            "Payment Attempt",
            "ATTEMPT-REFUNDED-001",
            ["name", "status", "is_simulated", "payment_method"],
            as_dict=True,
        )
        get_payment_account.assert_called_once_with("Cash")

    def test_full_refund_requires_exact_credit_note_without_stock_update(self):
        invoice = SimpleNamespace(
            name="SINV-001",
            docstatus=1,
            is_return=0,
            company="Crispy Haven - CH",
            customer="Walk-in Kiosk Customer",
            grand_total=250,
            precision=lambda _field: 2,
            items=[SimpleNamespace(item_code="ITEM-1", qty=2, amount=250)],
        )
        credit_note = SimpleNamespace(
            docstatus=1,
            is_return=1,
            return_against=invoice.name,
            company=invoice.company,
            customer=invoice.customer,
            update_stock=0,
            grand_total=-250,
            items=[SimpleNamespace(item_code="ITEM-1", qty=-2, amount=-250)],
        )

        self.assertIsNone(_verify_full_refund_invoice(credit_note, invoice))

        credit_note.update_stock = 1
        self.assertIn("must not create stock movements", _verify_full_refund_invoice(credit_note, invoice))

    def test_refund_payment_must_be_fully_allocated_to_matching_credit_note(self):
        order = SimpleNamespace(customer="Walk-in Customer", company="Crispy Haven - CH")
        attempt = SimpleNamespace(name="ATTEMPT-1", payment_method="Cash", is_simulated=0)
        credit_note = SimpleNamespace(
            name="SINV-RET-001",
            custom_ch_refund_operation_key="refund-operation",
            debit_to="Debtors - CH",
            grand_total=-250,
        )
        payment_entry = SimpleNamespace(
            docstatus=1,
            payment_type="Pay",
            party_type="Customer",
            party=order.customer,
            company=order.company,
            mode_of_payment="Cash",
            custom_ch_payment_operation_key="refund:refund-operation:payment",
            custom_ch_payment_attempt=attempt.name,
            custom_ch_demo_payment=0,
            paid_from="Cash - CH",
            paid_to=credit_note.debit_to,
            paid_amount=250,
            received_amount=250,
            references=[
                SimpleNamespace(
                    reference_doctype="Sales Invoice",
                    reference_name=credit_note.name,
                    allocated_amount=-250,
                )
            ],
        )

        self.assertIsNone(
            _verify_refund_payment_entry(
                payment_entry,
                credit_note,
                order,
                attempt,
                "Cash - CH",
            )
        )
        payment_entry.references[0].allocated_amount = 0
        self.assertIn(
            "not fully allocated",
            _verify_refund_payment_entry(
                payment_entry,
                credit_note,
                order,
                attempt,
                "Cash - CH",
            ),
        )

    def test_refund_fingerprint_binds_reason_and_cashier(self):
        order = SimpleNamespace(name="SO-001")
        invoice = SimpleNamespace(
            name="SINV-001",
            grand_total=250,
            currency="PHP",
            precision=lambda _field: 2,
        )
        attempt = SimpleNamespace(name="ATTEMPT-1")

        original = _refund_request_fingerprint(
            order, invoice, attempt, "Customer request", "cashier@example.test", True
        )
        changed_reason = _refund_request_fingerprint(
            order, invoice, attempt, "Different reason", "cashier@example.test", True
        )
        changed_actor = _refund_request_fingerprint(
            order, invoice, attempt, "Customer request", "other@example.test", True
        )

        self.assertNotEqual(original, changed_reason)
        self.assertNotEqual(original, changed_actor)

    def test_only_completed_orders_can_be_refunded(self):
        order = Mock()
        order.docstatus = 1
        order.custom_ch_restaurant_status = "Ready"
        order.company = "Crispy Haven - CH"
        order.set_warehouse = "Main-Kitchen CH"

        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch("crispy_haven.api.make_sales_return") as make_sales_return,
        ):
            with self.assertRaises(frappe.ValidationError):
                refund_order(
                    "SO-001",
                    "Customer request",
                    "refund-key-123",
                    True,
                    "cashier@example.test",
                )

        make_sales_return.assert_not_called()

