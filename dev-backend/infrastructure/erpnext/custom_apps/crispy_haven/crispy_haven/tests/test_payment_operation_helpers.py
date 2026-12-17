from types import SimpleNamespace
from unittest import TestCase

import frappe
from unittest.mock import patch

from crispy_haven.api import (
    _calculate_payment_totals,
    _is_confirmed_non_commit_exception,
    _payment_request_fingerprint,
)


class QueryDeadlockError(Exception):
    pass


class TestPaymentOperationHelpers(TestCase):
    def make_order(self):
        return SimpleNamespace(
            grand_total=112,
            items=[SimpleNamespace(amount=112, item_tax_template=None)],
            precision=lambda field: 2,
            taxes_and_charges=None,
            taxes=[],
        )

    def test_payment_fingerprint_is_stable_for_identical_requests(self):
        values = {
            "sales_order": "SO-TEST-0001",
            "payment_method": "Cash",
            "amount": 149,
            "currency": "PHP",
            "cash_tendered": 200,
            "reference_no": "",
            "cash_received_confirmed": True,
            "actor_user": "cashier@example.test",
        }
        self.assertEqual(
            _payment_request_fingerprint(**values),
            _payment_request_fingerprint(**values),
        )

    def test_payment_fingerprint_binds_material_request_fields(self):
        base = {
            "sales_order": "SO-TEST-0001",
            "payment_method": "Cash",
            "amount": 149,
            "currency": "PHP",
            "cash_tendered": 200,
            "reference_no": "",
            "cash_received_confirmed": True,
            "actor_user": "cashier@example.test",
        }
        changed = {**base, "cash_tendered": 250}
        self.assertNotEqual(
            _payment_request_fingerprint(**base),
            _payment_request_fingerprint(**changed),
        )

    def test_payment_fingerprint_binds_discount_type_and_id_without_storing_id(self):
        base = {
            "sales_order": "SO-TEST-0001",
            "payment_method": "Cash",
            "amount": 80,
            "currency": "PHP",
            "cash_tendered": 100,
            "reference_no": "",
            "cash_received_confirmed": True,
            "actor_user": "cashier@example.test",
            "discount_type": "SENIOR",
            "discount_id_number": "SENIOR-123456",
        }

        self.assertNotEqual(
            _payment_request_fingerprint(**base),
            _payment_request_fingerprint(**{**base, "discount_id_number": "SENIOR-654321"}),
        )

    def test_senior_pwd_totals_are_server_calculated_from_vat_inclusive_gross(self):
        order = self.make_order()

        with patch("crispy_haven.api._is_isolated_demo_environment", return_value=True):
            totals = _calculate_payment_totals(order, "SENIOR", "SENIOR-123456")

        self.assertEqual(totals["gross_total"], 112)
        self.assertEqual(totals["vat_exempt_sales"], 100)
        self.assertEqual(totals["discount_amount"], 20)
        self.assertEqual(totals["net_amount_payable"], 80)

    def test_senior_pwd_totals_reject_invalid_ids_and_existing_tax_rows(self):
        order = self.make_order()
        with patch("crispy_haven.api._is_isolated_demo_environment", return_value=True):
            with self.assertRaises(frappe.ValidationError):
                _calculate_payment_totals(order, "PWD", "short")
            order.taxes = [frappe._dict({"rate": 12})]
            with self.assertRaises(frappe.ValidationError):
                _calculate_payment_totals(order, "PWD", "PWD-123456")

    def test_senior_pwd_totals_are_unavailable_outside_isolated_tests(self):
        order = self.make_order()
        with patch("crispy_haven.api._is_isolated_demo_environment", return_value=False):
            with self.assertRaises(frappe.PermissionError):
                _calculate_payment_totals(order, "PWD", "PWD-123456")

    def test_only_explicit_database_deadlocks_are_confirmed_non_commit(self):
        self.assertTrue(_is_confirmed_non_commit_exception(QueryDeadlockError("deadlock")))
        self.assertFalse(_is_confirmed_non_commit_exception(TimeoutError("request timed out")))
        self.assertFalse(_is_confirmed_non_commit_exception(RuntimeError("connection lost")))
