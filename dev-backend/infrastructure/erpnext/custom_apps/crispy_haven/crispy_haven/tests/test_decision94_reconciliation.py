import hashlib
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven.api import (
    accept_order,
    _find_sales_invoice_for_operation,
    _find_stock_entry_for_operation,
    _finalize_payment_entry,
    _notify_reconciliation_user,
    _record_event,
    _require_actor,
    _require_reconciliation_user,
    _verify_material_issue,
    _verify_sales_invoice,
    record_payment,
    reconcile_acceptance_outcome,
    reconcile_payment_outcome,
)


class TestDecision94Reconciliation(TestCase):
    def tearDown(self):
        frappe.db.rollback()

    def test_actor_must_match_authenticated_session(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "cashier@example.test"
            with self.assertRaises(frappe.PermissionError):
                _require_actor("different-cashier@example.test", {"Cashier"})
        finally:
            frappe.session.user = previous

    def test_reconciliation_requires_configured_authenticated_user(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "Cashier@example.test"
            with patch(
                "crispy_haven.api.frappe.conf",
                {"crispy_haven_reconciliation_user": "business-owner@example.test"},
            ):
                with self.assertRaises(frappe.PermissionError):
                    _require_reconciliation_user()
        finally:
            frappe.session.user = previous

    def test_reconciliation_fails_closed_when_identity_is_not_configured(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "business-owner@example.test"
            with patch(
                "crispy_haven.api.frappe.conf",
                {"crispy_haven_reconciliation_user": None},
            ):
                with self.assertRaises(frappe.PermissionError):
                    _require_reconciliation_user()
        finally:
            frappe.session.user = previous

    def test_builtin_administrator_cannot_be_designated(self):
        previous = frappe.session.user
        try:
            for platform_user in ("Administrator", "administrator", "Guest", "guest"):
                frappe.session.user = platform_user
                with patch(
                    "crispy_haven.api.frappe.conf",
                    {"crispy_haven_reconciliation_user": platform_user},
                ):
                    with self.assertRaises(frappe.PermissionError):
                        _require_reconciliation_user()
        finally:
            frappe.session.user = previous

    def test_configured_reconciliation_user_is_blocked_until_role_is_approved(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "business-owner@example.test"
            with patch(
                "crispy_haven.api.frappe.conf",
                {"crispy_haven_reconciliation_user": "business-owner@example.test"},
            ), patch(
                "crispy_haven.api.frappe.get_roles",
                return_value=["Administrator"],
            ):
                with self.assertRaises(frappe.PermissionError):
                    _require_reconciliation_user()
        finally:
            frappe.session.user = previous

    def test_reconciliation_denies_users_without_an_approved_role(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "business-owner@example.test"
            for roles in (
                [],
                ["Cashier"],
                ["Crispy Haven Application Admin"],
                ["Kitchen Staff"],
            ):
                with patch(
                    "crispy_haven.api.frappe.conf",
                    {"crispy_haven_reconciliation_user": "business-owner@example.test"},
                ), patch(
                    "crispy_haven.api.frappe.get_roles",
                    return_value=roles,
                ):
                    with self.assertRaises(frappe.PermissionError):
                        _require_reconciliation_user()
        finally:
            frappe.session.user = previous

    def test_reconciliation_operations_fail_before_order_access(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "business-owner@example.test"
            with patch(
                "crispy_haven.api.frappe.conf",
                {"crispy_haven_reconciliation_user": "business-owner@example.test"},
            ), patch(
                "crispy_haven.api.frappe.get_roles",
                return_value=["Administrator"],
            ), patch("crispy_haven.api._lock_sales_order") as lock_order:
                for operation in (reconcile_payment_outcome, reconcile_acceptance_outcome):
                    with self.assertRaises(frappe.PermissionError):
                        operation(
                            sales_order="SO-TEST",
                            decision="MARK_OUTCOME_UNKNOWN",
                            evidence_reference="ERPNext/TEST",
                            reason="verification",
                        )
                lock_order.assert_not_called()
        finally:
            frappe.session.user = previous

    def test_payment_reconciliation_cannot_reopen_a_rejected_order(self):
        order = frappe._dict(
            {
                "name": "SO-REJECTED-TEST",
                "docstatus": 1,
                "custom_ch_restaurant_status": "Rejected",
                "custom_ch_demo_payment": 0,
                "custom_ch_payment_attempt": "PAY-REJECTED-TEST",
            }
        )
        attempt = frappe._dict(
            {
                "name": "PAY-REJECTED-TEST",
                "status": "Outcome Unknown",
                "is_simulated": 0,
                "payment_method": "Cash",
                "failure_reason": None,
            }
        )
        with (
            patch("crispy_haven.api._require_reconciliation_user", return_value="owner@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._find_payment_entry_for_operation") as find_entry,
        ):
            with self.assertRaises(frappe.ValidationError):
                reconcile_payment_outcome(
                    sales_order=order.name,
                    decision="CONFIRM_AUTHORITATIVE_ADVANCE",
                    evidence_reference="ERPNext/PayEntry/TEST",
                    reason="state guard test",
                )
        find_entry.assert_not_called()
        self.assertEqual(order.custom_ch_restaurant_status, "Rejected")

    def test_acceptance_reconciliation_cannot_reopen_a_rejected_order(self):
        order = frappe._dict(
            {
                "name": "SO-REJECTED-ACCEPTANCE",
                "docstatus": 1,
                "custom_ch_restaurant_status": "Rejected",
                "custom_ch_acceptance_status": "Outcome Unknown",
                "items": [],
            }
        )
        with (
            patch("crispy_haven.api._require_reconciliation_user", return_value="owner@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._find_stock_entry_for_operation") as find_issue,
            patch("crispy_haven.api._find_sales_invoice_for_operation") as find_invoice,
        ):
            with self.assertRaises(frappe.ValidationError):
                reconcile_acceptance_outcome(
                    sales_order=order.name,
                    decision="CONFIRM_AUTHORITATIVE_ACCEPTANCE",
                    evidence_reference="ERPNext/StockEntry/TEST",
                    reason="state guard test",
                )
        find_issue.assert_not_called()
        find_invoice.assert_not_called()
        self.assertEqual(order.custom_ch_restaurant_status, "Rejected")

    def test_payment_finalization_rejects_simulated_attempt(self):
        order = frappe._dict(
            {
                "name": "SO-DEMO-FINALIZE",
                "docstatus": 1,
                "custom_ch_restaurant_status": "Awaiting Payment",
                "custom_ch_demo_payment": 1,
            }
        )
        attempt = frappe._dict(
            {
                "name": "PAY-DEMO-FINALIZE",
                "status": "Simulated",
                "is_simulated": 1,
                "payment_method": "E-Wallet",
            }
        )
        with self.assertRaises(frappe.ValidationError):
            _finalize_payment_entry(attempt, order, frappe._dict(), "cashier@example.test")
        self.assertEqual(order.custom_ch_restaurant_status, "Awaiting Payment")

    def test_cash_payment_finalization_requires_method_and_account_parity(self):
        order = frappe._dict(
            {
                "name": "SO-CASH-PARITY",
                "docstatus": 1,
                "custom_ch_restaurant_status": "Awaiting Payment",
                "custom_ch_demo_payment": 0,
                "customer": "Walk-in Kiosk Customer",
                "company": "Crispy Haven - CH",
            }
        )
        order.db_set = Mock()
        attempt = frappe._dict(
            {
                "name": "PAY-CASH-PARITY",
                "status": "Pending",
                "is_simulated": 0,
                "payment_method": "Cash",
                "amount": 100,
                "accounting_operation_id": "OP-CASH-PARITY",
                "accounting_retry_count": 0,
                "idempotency_key": "cash-parity-test-001",
                "resolved_at": None,
            }
        )
        attempt.save = Mock()
        payment_entry = frappe._dict(
            {
                "name": "PE-CASH-PARITY",
                "docstatus": 1,
                "payment_type": "Receive",
                "party_type": "Customer",
                "party": order.customer,
                "company": order.company,
                "mode_of_payment": "Card",
                "paid_to": "Cash - CH",
                "custom_ch_demo_payment": 0,
                "custom_ch_payment_attempt": attempt.name,
                "custom_ch_payment_operation_key": "OP-CASH-PARITY:0",
                "paid_amount": 100,
                "received_amount": 100,
            }
        )
        with (
            patch("crispy_haven.api._get_payment_account", return_value="Cash - CH"),
            patch("crispy_haven.api._payment_entry_sales_order_allocation", return_value=100),
            patch("crispy_haven.api._record_event"),
            patch("crispy_haven.api.frappe.db.commit") as commit,
        ):
            with self.assertRaises(frappe.ValidationError):
                _finalize_payment_entry(attempt, order, payment_entry, "cashier@example.test")

        self.assertEqual(attempt.status, "Outcome Unknown")
        self.assertEqual(attempt.payment_entry, payment_entry.name)
        attempt.save.assert_called_once_with(ignore_permissions=True)
        order.db_set.assert_not_called()
        commit.assert_called_once_with()

    def test_cash_payment_finalization_accepts_only_exact_verified_advance(self):
        order = frappe._dict(
            {
                "name": "SO-CASH-VALID",
                "docstatus": 1,
                "custom_ch_restaurant_status": "Awaiting Payment",
                "custom_ch_demo_payment": 0,
                "customer": "Walk-in Kiosk Customer",
                "company": "Crispy Haven - CH",
            }
        )
        order.db_set = Mock()
        attempt = frappe._dict(
            {
                "name": "PAY-CASH-VALID",
                "status": "Pending",
                "is_simulated": 0,
                "payment_method": "Cash",
                "amount": 100,
                "accounting_operation_id": "OP-CASH-VALID",
                "accounting_retry_count": 0,
                "idempotency_key": "cash-valid-test-001",
                "resolved_at": None,
            }
        )
        attempt.save = Mock()
        payment_entry = frappe._dict(
            {
                "name": "PE-CASH-VALID",
                "docstatus": 1,
                "payment_type": "Receive",
                "party_type": "Customer",
                "party": order.customer,
                "company": order.company,
                "mode_of_payment": "Cash",
                "paid_to": "Cash - CH",
                "custom_ch_demo_payment": 0,
                "custom_ch_payment_attempt": attempt.name,
                "custom_ch_payment_operation_key": "OP-CASH-VALID:0",
                "paid_amount": 100,
                "received_amount": 100,
            }
        )
        with (
            patch("crispy_haven.api._get_payment_account", return_value="Cash - CH"),
            patch("crispy_haven.api._payment_entry_sales_order_allocation", return_value=100),
            patch("crispy_haven.api._serialize_payment_attempt", return_value={"status": "Confirmed"}),
            patch("crispy_haven.api._record_event"),
        ):
            result = _finalize_payment_entry(attempt, order, payment_entry, "cashier@example.test")

        self.assertEqual(result, {"status": "Confirmed"})
        self.assertEqual(attempt.status, "Confirmed")
        attempt.save.assert_called_once_with(ignore_permissions=True)
        order.db_set.assert_called_once()
        self.assertEqual(order.db_set.call_args.args[0]["custom_ch_restaurant_status"], "Awaiting Kitchen")

    def test_confirmed_payment_replay_cannot_reopen_rejected_order(self):
        order = frappe._dict(
            {
                "name": "SO-REJECTED-REPLAY",
                "docstatus": 1,
                "custom_ch_restaurant_status": "Rejected",
                "custom_ch_demo_payment": 0,
            }
        )
        attempt = frappe._dict(
            {
                "name": "PAY-REJECTED-REPLAY",
                "status": "Confirmed",
                "is_simulated": 0,
                "payment_method": "Cash",
            }
        )
        with self.assertRaises(frappe.ValidationError):
            _finalize_payment_entry(attempt, order, frappe._dict(), "cashier@example.test")
        self.assertEqual(order.custom_ch_restaurant_status, "Rejected")

    def test_reconciliation_rejects_platform_privilege_roles(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "business-owner@example.test"
            for role in ("System Manager",):
                with patch(
                    "crispy_haven.api.frappe.conf",
                    {"crispy_haven_reconciliation_user": "business-owner@example.test"},
                ), patch(
                    "crispy_haven.api.frappe.get_roles",
                    return_value=[role],
                ):
                    with self.assertRaises(frappe.PermissionError):
                        _require_reconciliation_user()
        finally:
            frappe.session.user = previous

    def test_reconciliation_requires_authoritative_evidence_reference(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "business-owner@example.test"
            with patch(
                "crispy_haven.api._require_reconciliation_user",
                return_value="business-owner@example.test",
            ):
                with self.assertRaises(frappe.ValidationError):
                    reconcile_payment_outcome(
                        sales_order="SO-TEST",
                        decision="CONFIRM_AUTHORITATIVE_ADVANCE",
                        evidence_reference="",
                        reason="test",
                    )
        finally:
            frappe.session.user = previous

    def test_reconciliation_requires_a_recorded_reason(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "business-owner@example.test"
            with patch(
                "crispy_haven.api._require_reconciliation_user",
                return_value="business-owner@example.test",
            ):
                with self.assertRaises(frappe.ValidationError):
                    reconcile_payment_outcome(
                        sales_order="SO-TEST",
                        decision="MARK_OUTCOME_UNKNOWN",
                        evidence_reference="ERPNext/PayEntry/TEST",
                        reason="",
                    )
        finally:
            frappe.session.user = previous

    def test_expired_payment_request_expires_order_without_creating_attempt(self):
        order = frappe._dict(
            {
                "name": "SO-EXPIRED-TEST",
                "docstatus": 1,
                "custom_ch_restaurant_status": "Awaiting Payment",
                "grand_total": 10,
                "currency": "PHP",
            }
        )
        order.precision = Mock(return_value=2)

        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.db.get_value", return_value=None),
            patch("crispy_haven.api._is_expired", return_value=True),
            patch("crispy_haven.api._expire_pending_demo_attempts"),
            patch("crispy_haven.api._has_active_demo_payment_attempt", return_value=False),
            patch("crispy_haven.api._expire_order") as expire_order,
            patch("crispy_haven.api._make_payment_attempt") as make_attempt,
            patch("crispy_haven.api.frappe.db.commit") as commit,
        ):
            result = record_payment(
                sales_order=order.name,
                payment_method="Cash",
                idempotency_key="expired-payment-attempt-001",
                actor_user="cashier@example.test",
                cash_tendered=10,
                cash_received_confirmed=True,
            )

        self.assertEqual(result["status"], "Expired")
        self.assertEqual(result["sales_order"], order.name)
        expire_order.assert_called_once_with(order)
        commit.assert_called_once()
        make_attempt.assert_not_called()

    def test_duplicate_submitted_stock_entry_identity_is_rejected(self):
        duplicate_rows = [{"name": "SE-001"}, {"name": "SE-002"}]
        with patch("crispy_haven.api.frappe.get_all", return_value=duplicate_rows):
            with self.assertRaises(frappe.ValidationError):
                _find_stock_entry_for_operation("SO-001:material-issue")

    def test_duplicate_submitted_invoice_identity_is_rejected(self):
        duplicate_rows = [{"name": "INV-001"}, {"name": "INV-002"}]
        with patch("crispy_haven.api.frappe.get_all", return_value=duplicate_rows):
            with self.assertRaises(frappe.ValidationError):
                _find_sales_invoice_for_operation("SO-001:sales-invoice")

    def test_missing_submitted_documents_are_not_treated_as_duplicates(self):
        with patch("crispy_haven.api.frappe.get_all", return_value=[]):
            self.assertIsNone(_find_stock_entry_for_operation("SO-001:material-issue"))
            self.assertIsNone(_find_sales_invoice_for_operation("SO-001:sales-invoice"))

    def test_interrupted_acceptance_replay_reuses_existing_submitted_stock_entry(self):
        submitted_issue = type(
            "SubmittedIssue",
            (),
            {
                "name": "SE-INTERRUPTED",
                "docstatus": 1,
                "custom_ch_stock_operation_key": "SO-001:material-issue",
                "custom_ch_sales_order": "SO-001",
            },
        )()
        with patch(
            "crispy_haven.api.frappe.get_all",
            return_value=[{"name": "SE-INTERRUPTED"}],
        ), patch(
            "crispy_haven.api.frappe.get_doc",
            return_value=submitted_issue,
        ):
            found = _find_stock_entry_for_operation("SO-001:material-issue")
            self.assertEqual(found.name, "SE-INTERRUPTED")

    def test_interrupted_acceptance_replay_reuses_existing_submitted_invoice(self):
        submitted_invoice = type(
            "SubmittedInvoice",
            (),
            {
                "name": "INV-INTERRUPTED",
                "docstatus": 1,
                "update_stock": 0,
                "custom_ch_sales_invoice_operation_key": "SO-001:sales-invoice",
            },
        )()
        with patch(
            "crispy_haven.api.frappe.get_all",
            return_value=[{"name": "INV-INTERRUPTED"}],
        ), patch(
            "crispy_haven.api.frappe.get_doc",
            return_value=submitted_invoice,
        ):
            found = _find_sales_invoice_for_operation("SO-001:sales-invoice")
            self.assertEqual(found.name, "INV-INTERRUPTED")

    def test_draft_stock_entry_matching_operation_key_is_blocked(self):
        draft_issue = type(
            "DraftIssue",
            (),
            {"name": "SE-DRAFT", "docstatus": 0},
        )()
        with patch(
            "crispy_haven.api.frappe.get_all",
            return_value=[{"name": "SE-DRAFT", "docstatus": 0}],
        ), patch(
            "crispy_haven.api.frappe.get_doc",
            return_value=draft_issue,
        ):
            with self.assertRaises(frappe.ValidationError):
                _find_stock_entry_for_operation("SO-001:material-issue")

    def test_cancelled_invoice_matching_operation_key_is_blocked(self):
        cancelled_invoice = type(
            "CancelledInvoice",
            (),
            {"name": "INV-CANCELLED", "docstatus": 2},
        )()
        with patch(
            "crispy_haven.api.frappe.get_all",
            return_value=[{"name": "INV-CANCELLED", "docstatus": 2}],
        ), patch(
            "crispy_haven.api.frappe.get_doc",
            return_value=cancelled_invoice,
        ):
            with self.assertRaises(frappe.ValidationError):
                _find_sales_invoice_for_operation("SO-001:sales-invoice")

    def test_material_issue_wrong_item_quantity_is_rejected(self):
        order = type("Order", (), {
            "name": "SO-001",
            "company": "Crispy Haven - CH",
        })()
        stock_item = type("StockItem", (), {
            "item_code": "BURGER",
            "qty": 2,
        })()
        issue = type("Issue", (), {
            "docstatus": 1,
            "stock_entry_type": "Material Issue",
            "purpose": "Material Issue",
            "company": "Crispy Haven - CH",
            "from_warehouse": "Main-Kitchen CH",
            "custom_ch_sales_order": "SO-001",
            "name": "SE-001",
            "items": [type("IssueLine", (), {
                "item_code": "BURGER",
                "qty": 1,
                "s_warehouse": "Main-Kitchen CH",
            })()],
        })()
        with patch("crispy_haven.api.frappe.get_all", return_value=[]):
            error = _verify_material_issue(issue, order, [stock_item])
        self.assertIn("item codes or quantities", error)

    def test_material_issue_wrong_warehouse_is_rejected(self):
        order = type("Order", (), {
            "name": "SO-001",
            "company": "Crispy Haven - CH",
        })()
        stock_item = type("StockItem", (), {"item_code": "BURGER", "qty": 1})()
        issue = type("Issue", (), {
            "docstatus": 1,
            "stock_entry_type": "Material Issue",
            "purpose": "Material Issue",
            "company": "Crispy Haven - CH",
            "from_warehouse": "Wrong-Warehouse",
            "custom_ch_sales_order": "SO-001",
            "name": "SE-001",
            "items": [],
        })()
        error = _verify_material_issue(issue, order, [stock_item])
        self.assertIn("warehouse", error)

    def test_sales_invoice_nonzero_outstanding_is_rejected(self):
        order = type("Order", (), {
            "name": "SO-001",
            "customer": "Walk-in Kiosk Customer",
            "company": "Crispy Haven - CH",
            "grand_total": 149,
            "items": [type("OrderLine", (), {"item_code": "BURGER", "qty": 1})()],
        })()
        invoice = type("Invoice", (), {
            "docstatus": 1,
            "update_stock": 0,
            "customer": "Walk-in Kiosk Customer",
            "company": "Crispy Haven - CH",
            "grand_total": 149,
            "outstanding_amount": 149,
            "precision": lambda self, field: 2,
            "items": [type("InvoiceLine", (), {"item_code": "BURGER", "qty": 1})()],
        })()
        error = _verify_sales_invoice(invoice, order, False)
        self.assertIn("outstanding", error)

    def test_sales_invoice_missing_advance_allocation_is_rejected(self):
        order = type("Order", (), {
            "name": "SO-001",
            "customer": "Walk-in Kiosk Customer",
            "company": "Crispy Haven - CH",
            "grand_total": 149,
            "items": [type("OrderLine", (), {"item_code": "BURGER", "qty": 1})()],
        })()
        invoice = type("Invoice", (), {
            "docstatus": 1,
            "update_stock": 0,
            "customer": "Walk-in Kiosk Customer",
            "company": "Crispy Haven - CH",
            "grand_total": 149,
            "outstanding_amount": 0,
            "precision": lambda self, field: 2,
            "items": [type("InvoiceLine", (), {"item_code": "BURGER", "qty": 1})()],
        })()
        with patch(
            "crispy_haven.api._invoice_has_reconciled_advance",
            return_value=False,
        ):
            error = _verify_sales_invoice(invoice, order, False)
        self.assertIn("advance", error)

    def test_simulated_sales_invoice_also_requires_advance_allocation(self):
        order = type("Order", (), {
            "name": "SO-DEMO-001",
            "customer": "Walk-in Kiosk Customer",
            "company": "Crispy Haven - CH",
            "grand_total": 149,
            "items": [type("OrderLine", (), {"item_code": "BURGER", "qty": 1})()],
        })()
        invoice = type("Invoice", (), {
            "docstatus": 1,
            "update_stock": 0,
            "customer": order.customer,
            "company": order.company,
            "grand_total": 149,
            "outstanding_amount": 0,
            "custom_ch_demo_payment": 1,
            "precision": lambda self, field: 2,
            "items": [type("InvoiceLine", (), {"item_code": "BURGER", "qty": 1})()],
        })()
        with patch(
            "crispy_haven.api._invoice_has_reconciled_advance",
            return_value=False,
        ):
            error = _verify_sales_invoice(invoice, order, True)
        self.assertIn("advance", error)

    def test_reconciliation_audit_event_contains_actor_and_evidence(self):
        order = type("Order", (), {"name": "SO-001"})()
        with (
            patch("crispy_haven.api.frappe.as_json", side_effect=lambda value: value),
            patch("crispy_haven.api.frappe.get_doc") as get_doc,
            patch(
                "crispy_haven.api.frappe.get_roles",
                return_value=["Cashier", "All", "Guest"],
            ),
        ):
            get_doc.return_value = type(
                "Comment",
                (),
                {"insert": lambda self, ignore_permissions=False: None},
            )()
            _record_event(
                order,
                "payment_reconciliation_confirmed",
                {"evidence_reference": "ERPNext/TEST", "reason": "verified"},
                "business-owner@example.test",
                idempotency_key="payment-idempotency-001",
            )
        payload = get_doc.call_args.args[0]
        self.assertEqual(payload["doctype"], "Comment")
        self.assertEqual(payload["reference_name"], "SO-001")
        self.assertEqual(payload["content"]["correlation_id"], "SO-001")
        self.assertEqual(
            payload["content"]["effective_roles"],
            ["All", "Cashier", "Guest"],
        )
        self.assertEqual(
            payload["content"]["idempotency_key_hash"],
            hashlib.sha256(b"payment-idempotency-001").hexdigest(),
        )

    def test_public_status_version_increments_only_when_public_category_changes(self):
        order = frappe._dict(
            {
                "name": "SO-001",
                "custom_ch_restaurant_status": "Ready",
                "custom_ch_public_status_category": "PREPARING",
                "custom_ch_public_status_version": 7,
            }
        )
        order.db_set = Mock()
        with patch("crispy_haven.api.frappe.as_json", side_effect=lambda value: value), patch(
            "crispy_haven.api.frappe.get_doc"
        ) as get_doc:
            get_doc.return_value = type(
                "Comment",
                (),
                {"insert": lambda self, ignore_permissions=False: None},
            )()
            _record_event(order, "ready", "Checklist complete.", "kitchen@example.test")

        order.db_set.assert_called_once_with(
            {
                "custom_ch_public_status_category": "READY",
                "custom_ch_public_status_version": 8,
            },
            update_modified=False,
        )

        same_category_order = frappe._dict(
            {
                "name": "SO-002",
                "custom_ch_restaurant_status": "Preparing",
                "custom_ch_public_status_category": "PREPARING",
                "custom_ch_public_status_version": 4,
            }
        )
        same_category_order.db_set = Mock()
        with patch("crispy_haven.api.frappe.as_json", side_effect=lambda value: value), patch(
            "crispy_haven.api.frappe.get_doc"
        ) as get_doc:
            get_doc.return_value = type(
                "Comment",
                (),
                {"insert": lambda self, ignore_permissions=False: None},
            )()
            _record_event(same_category_order, "kitchen_started", "Started.", "kitchen@example.test")
        same_category_order.db_set.assert_not_called()

    def test_realtime_notification_targets_configured_reconciliation_user(self):
        order = type("Order", (), {"name": "SO-001"})()
        with patch(
            "crispy_haven.api.frappe.conf",
            {"crispy_haven_reconciliation_user": "business-owner@example.test"},
        ), patch("crispy_haven.api.frappe.publish_realtime") as publish:
            sent = _notify_reconciliation_user(
                order,
                "payment_outcome_unknown",
                "manual reconciliation required",
            )
        self.assertTrue(sent)
        kwargs = publish.call_args.kwargs
        self.assertEqual(kwargs["user"], "business-owner@example.test")
        self.assertEqual(kwargs["message"]["sales_order"], "SO-001")

    def test_notification_without_configured_identity_logs_and_does_not_send(self):
        order = type("Order", (), {"name": "SO-001"})()
        with patch(
            "crispy_haven.api.frappe.conf",
            {"crispy_haven_reconciliation_user": None},
        ), patch("crispy_haven.api.frappe.log_error") as log_error, patch(
            "crispy_haven.api.frappe.publish_realtime"
        ) as publish:
            sent = _notify_reconciliation_user(
                order,
                "payment_outcome_unknown",
                "manual reconciliation required",
            )
        self.assertFalse(sent)
        log_error.assert_called_once()
        publish.assert_not_called()

    def test_notification_never_targets_builtin_administrator(self):
        order = type("Order", (), {"name": "SO-001"})()
        with patch(
            "crispy_haven.api.frappe.conf",
            {"crispy_haven_reconciliation_user": "Administrator"},
        ), patch("crispy_haven.api.frappe.log_error") as log_error, patch(
            "crispy_haven.api.frappe.publish_realtime"
        ) as publish:
            sent = _notify_reconciliation_user(
                order,
                "payment_outcome_unknown",
                "manual reconciliation required",
            )
        self.assertFalse(sent)
        log_error.assert_called_once()
        publish.assert_not_called()


class TestAcceptanceInterruptionBoundaries(TestCase):
    def make_order(self):
        class Order:
            def __init__(self, values):
                self.__dict__.update(values)

            def get(self, key, default=None):
                return getattr(self, key, default)

            def db_set(self, values, update_modified=False):
                self.__dict__.update(values)

            def reload(self):
                return self

            def update_reserved_qty(self):
                self.reservation_qty_refresh_ignore_permissions = self.flags.ignore_permissions
                self.reservation_qty_refreshed = True

        return Order(
            {
                "name": "SO-ACCEPT-TEST",
                "docstatus": 1,
                "company": "Crispy Haven - CH",
                "grand_total": 100,
                "custom_ch_restaurant_status": "Awaiting Kitchen",
                "custom_ch_demo_payment": 1,
                "custom_ch_payment_attempt": None,
                "custom_ch_acceptance_attempt_count": 0,
                "flags": frappe._dict({"ignore_permissions": False}),
                "items": [
                    frappe._dict(
                        {
                            "name": "SOI-ACCEPT-TEST",
                            "item_code": "ITEM-001",
                            "qty": 1,
                            "is_stock_item": 1,
                        }
                    )
                ],
            }
        )

    def run_interrupted_acceptance(self, checkpoint):
        order = self.make_order()
        issue = Mock()
        issue.name = "SE-ACCEPT-TEST"
        issue.items = []
        reservation = Mock()
        reservation.flags = frappe._dict({"ignore_permissions": False})
        reservation.cancel.side_effect = lambda: setattr(
            reservation,
            "cancel_ignore_permissions",
            reservation.flags.ignore_permissions,
        )
        invoice = Mock()
        invoice.name = "INV-ACCEPT-TEST"
        failure = RuntimeError(f"simulated interruption: {checkpoint}")

        if checkpoint == "before_stock_entry_insert":
            reservation_check = Mock(side_effect=failure)
        else:
            reservation_check = Mock()
        if checkpoint == "after_stock_entry_insert":
            issue.submit.side_effect = failure
        if checkpoint == "after_stock_entry_submission":
            material_verification = Mock(side_effect=failure)
        else:
            material_verification = Mock(return_value=None)
        if checkpoint == "after_reservation_reconciliation":
            invoice_lookup = Mock(side_effect=failure)
        else:
            invoice_lookup = Mock(return_value=None)
        if checkpoint == "after_sales_invoice_insert":
            invoice.submit.side_effect = failure
        if checkpoint == "after_sales_invoice_submission":
            invoice_verification = Mock(side_effect=failure)
        else:
            invoice_verification = Mock(return_value=None)

        def db_set(values, update_modified=False):
            if (
                checkpoint == "before_final_order_status_update"
                and values.get("custom_ch_restaurant_status") == "Preparing"
            ):
                raise failure
            order.__dict__.update(values)

        order.db_set = Mock(side_effect=db_set)
        reservation_rows = [[{"name": "SRE-ACCEPT-TEST"}], []] if (
            checkpoint == "after_reservation_reconciliation"
        ) else []

        def rollback_to_savepoint(save_point=None):
            self.assertEqual(save_point, "crispy_haven_accept_order")
            order.__dict__.update(
                {
                    "custom_ch_restaurant_status": "Awaiting Kitchen",
                    "custom_ch_acceptance_status": "Not Started",
                    "custom_ch_material_issue_status": "Not Started",
                    "custom_ch_sales_invoice_status": "Not Started",
                    "custom_ch_stock_entry": None,
                    "custom_ch_sales_invoice": None,
                }
            )

        def get_doc(doctype_or_values, name=None, **kwargs):
            if doctype_or_values == "Stock Reservation Entry":
                return reservation
            return issue

        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=100),
            patch("crispy_haven.api._assert_full_reservation", reservation_check),
            patch("crispy_haven.api._find_stock_entry_for_operation", return_value=None),
            patch("crispy_haven.api._verify_material_issue", material_verification),
            patch("crispy_haven.api._find_sales_invoice_for_operation", invoice_lookup),
            patch("crispy_haven.api._verify_sales_invoice", invoice_verification),
            patch("crispy_haven.api._prepare_sales_invoice", return_value=invoice),
            patch("crispy_haven.api.frappe.get_doc", side_effect=get_doc),
            patch("crispy_haven.api.frappe.get_all", side_effect=reservation_rows or [[], []]),
            patch("crispy_haven.api.frappe.db.savepoint"),
            patch(
                "crispy_haven.api.frappe.db.rollback",
                side_effect=rollback_to_savepoint,
            ) as rollback,
            patch("crispy_haven.api.frappe.db.commit") as commit,
            patch("crispy_haven.api._record_event") as record_event,
            patch("crispy_haven.api._notify_reconciliation_user"),
        ):
            with self.assertRaisesRegex(RuntimeError, "simulated interruption"):
                accept_order(order.name, "kitchen@example.test")

        self.assertEqual(order.custom_ch_acceptance_status, "Outcome Unknown")
        self.assertEqual(order.custom_ch_restaurant_status, "Awaiting Kitchen")
        self.assertIsNone(order.custom_ch_stock_entry)
        self.assertIsNone(order.custom_ch_sales_invoice)
        rollback.assert_called_once_with(save_point="crispy_haven_accept_order")
        commit.assert_called_once_with()
        self.assertEqual(record_event.call_args.args[1], "kitchen_acceptance_outcome_unknown")
        if checkpoint == "after_reservation_reconciliation":
            self.assertTrue(reservation.cancel_ignore_permissions)
            self.assertFalse(reservation.flags.ignore_permissions)
            self.assertTrue(order.reservation_qty_refreshed)
            self.assertTrue(order.reservation_qty_refresh_ignore_permissions)
            self.assertFalse(order.flags.ignore_permissions)
        return issue, invoice

    def test_interruption_checkpoints_fail_closed_and_are_audited(self):
        checkpoints = (
            "before_stock_entry_insert",
            "after_stock_entry_insert",
            "after_stock_entry_submission",
            "after_reservation_reconciliation",
            "after_sales_invoice_insert",
            "after_sales_invoice_submission",
            "before_final_order_status_update",
        )
        for checkpoint in checkpoints:
            with self.subTest(checkpoint=checkpoint):
                self.run_interrupted_acceptance(checkpoint)

    def test_repeated_acceptance_reuses_existing_submitted_documents(self):
        order = self.make_order()
        issue = Mock()
        issue.name = "SE-EXISTING"
        invoice = Mock()
        invoice.name = "INV-EXISTING"
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=100),
            patch("crispy_haven.api._find_stock_entry_for_operation", return_value=issue),
            patch("crispy_haven.api._verify_material_issue", return_value=None),
            patch("crispy_haven.api._find_sales_invoice_for_operation", return_value=invoice),
            patch("crispy_haven.api._verify_sales_invoice", return_value=None),
            patch("crispy_haven.api.frappe.get_all", return_value=[]),
            patch("crispy_haven.api.frappe.db.savepoint"),
            patch("crispy_haven.api._record_event"),
            patch("crispy_haven.api._serialize_order", return_value={"status": "Preparing"}),
        ):
            result = accept_order(order.name, "kitchen@example.test")

        self.assertEqual(result, {"status": "Preparing"})
        issue.insert.assert_not_called()
        issue.submit.assert_not_called()
        invoice.insert.assert_not_called()
        invoice.submit.assert_not_called()
        self.assertEqual(order.custom_ch_stock_entry, "SE-EXISTING")
        self.assertEqual(order.custom_ch_sales_invoice, "INV-EXISTING")

    def test_non_stock_acceptance_skips_material_issue_and_replays_invoice(self):
        order = self.make_order()
        order.items[0].is_stock_item = 0
        invoice = Mock()
        invoice.name = "INV-NON-STOCK"

        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=100),
            patch("crispy_haven.api._assert_full_reservation") as reservation_check,
            patch("crispy_haven.api._find_stock_entry_for_operation", return_value=None) as issue_lookup,
            patch("crispy_haven.api._verify_material_issue") as material_verification,
            patch("crispy_haven.api._find_sales_invoice_for_operation", return_value=None) as invoice_lookup,
            patch("crispy_haven.api._verify_sales_invoice", return_value=None),
            patch("crispy_haven.api._prepare_sales_invoice", return_value=invoice),
            patch("crispy_haven.api.frappe.get_all") as stock_queries,
            patch("crispy_haven.api.frappe.db.savepoint"),
            patch("crispy_haven.api._record_event"),
            patch(
                "crispy_haven.api._serialize_order",
                side_effect=lambda value: {
                    "status": value.custom_ch_restaurant_status,
                    "stock_entry": value.get("custom_ch_stock_entry"),
                    "sales_invoice": value.get("custom_ch_sales_invoice"),
                },
            ),
        ):
            first = accept_order(order.name, "kitchen@example.test")
            replay = accept_order(order.name, "kitchen@example.test")

        expected = {
            "status": "Preparing",
            "stock_entry": None,
            "sales_invoice": "INV-NON-STOCK",
        }
        self.assertEqual(first, expected)
        self.assertEqual(replay, expected)
        self.assertEqual(order.custom_ch_material_issue_status, "Not Required")
        invoice.insert.assert_called_once_with(ignore_permissions=True)
        self.assertIs(invoice.flags.ignore_permissions, True)
        invoice.submit.assert_called_once_with()
        reservation_check.assert_not_called()
        issue_lookup.assert_called_once_with("SO-ACCEPT-TEST:material-issue")
        invoice_lookup.assert_called_once_with("SO-ACCEPT-TEST:sales-invoice")
        material_verification.assert_not_called()
        stock_queries.assert_not_called()

    def test_non_stock_acceptance_rejects_unexpected_material_issue(self):
        order = self.make_order()
        order.items[0].is_stock_item = 0
        unexpected_issue = Mock()
        unexpected_issue.name = "SE-UNEXPECTED"

        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=100),
            patch("crispy_haven.api._find_stock_entry_for_operation", return_value=unexpected_issue),
            patch("crispy_haven.api._find_sales_invoice_for_operation") as invoice_lookup,
            patch("crispy_haven.api._prepare_sales_invoice") as prepare_invoice,
            patch("crispy_haven.api.frappe.db.savepoint"),
            patch("crispy_haven.api.frappe.db.rollback"),
            patch("crispy_haven.api.frappe.db.commit"),
            patch("crispy_haven.api._record_event"),
            patch("crispy_haven.api._notify_reconciliation_user"),
        ):
            with self.assertRaisesRegex(frappe.ValidationError, "non-stock order"):
                accept_order(order.name, "kitchen@example.test")

        invoice_lookup.assert_not_called()
        prepare_invoice.assert_not_called()
        self.assertEqual(order.custom_ch_acceptance_status, "Outcome Unknown")
